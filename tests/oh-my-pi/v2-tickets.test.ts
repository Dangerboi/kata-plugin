import { expect, test } from "bun:test";
import { Worker } from "node:worker_threads";
import { existsSync, mkdtempSync, readFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { eventually, holdKata, shortened } from "../support/kata-fixture";
import { LIMITS } from "../../plugins/oh-my-pi/core/limits";
import { v2Fixture } from "./v2-fixture";
import { execKata } from "../../core/node-host";
import { federationOffline, revisionConflict } from "../support/kata-errors";
import { OMP_KEYS } from "../support/host-keys";
import { metaWrite, touches } from "./omp-host";
import * as bus from "../../plugins/oh-my-pi/src/worker-bus";
import { records } from "../../plugins/oh-my-pi/src/worker-bus";
import { sessionKey } from "../../plugins/oh-my-pi/src/session-file";
import { describe as describeRecord } from "../../plugins/oh-my-pi/core/delegate-record";
import { testKataMeets } from "../support/kata-version";

// Behaviour that only the other hosts' todo tool still has (done with evidence, block, replace, held ticket closes) is in tests/pi/pi-tickets.test.ts.
const { binary, env, scratch, cwd, kata, show, labelsOf, childRef, issue, host, down, message, total, commentsOf, sessionParents, closesOf, reopenings, ran } = v2Fixture();
const namingPlan = (a: string, b: string) => [
  { phase: "Smoke test", items: [`v2test#${a}: write the script`, `v2test#${a}: bump the version`] },
  { phase: "Inbox", items: [`v2test#${b}: fetch the inbox`] },
];
const closeRef = (ref: string, proof: string) => kata(["close", ref, "--done", "--message", message, "--test", proof, "--json"]);
const titles = (view: any) => view.children.map((c: any) => c.title);
const notified = (app: { notices: any[][] }, pattern: RegExp) => app.notices.some(args => pattern.test(String(args[0])));
const begin = async () => { const app = host(); await app.event("session_start"); return app; };
const adopt = (app: { event: (name: string, data?: unknown) => Promise<unknown> }, ref: string) => app.event("input", { text: `/todo ref ${ref}`, source: "interactive" });
const todoStatusOf = async (ref: string) => (await show(ref)).issue.metadata?.["todo.status"];
const resultText = (result: any) => result.content.map((part: any) => part.text).join("\n") as string;
const quick = (body: () => Promise<void>) => shortened(LIMITS, "todoApplyMs", 2000, body);

test("a plan whose items name tickets creates no issue and no automatic parent", async () => {
  const app = await begin();
  const [a, b] = [await issue("Ticket A"), await issue("Ticket B")];
  const before = await total();
  const result = await app.call({ op: "init", list: namingPlan(a, b) });
  expect(result.isError).toBeUndefined();
  expect(await total()).toBe(before);
  expect(await sessionParents(app.sid)).toHaveLength(0);
  expect(app.list().map(phase => phase.name)).toEqual(["Smoke test", "Inbox"]);
  expect(app.list()[0].tasks[0]).toEqual({ content: `v2test#${a}: write the script`, status: "in_progress" });
  const started = (await show(a)).issue;
  expect(started.owner).toBe("v2-builder");
  expect(started.metadata["todo.status"]).toBe("in_progress");
  expect(started.metadata["todo.phase"]).toBeUndefined();
  expect((await show(b)).issue.owner).toBeUndefined();
});

test("an item without a ref in a plan of tickets creates exactly that issue and the automatic parent", async () => {
  const app = await begin();
  const [a, b] = [await issue("Ticket A"), await issue("Ticket B")];
  await app.call({ op: "init", list: namingPlan(a, b) });
  const before = await total();
  const appended = await app.call({ op: "append", items: ["update CHANGELOG"], phase: "Inbox" });
  expect(appended.isError).toBeUndefined();
  expect(await total()).toBe(before + 2);
  const parents = await sessionParents(app.sid);
  expect(parents).toHaveLength(1);
  expect(titles(await show(parents[0].qualified_id))).toEqual(["update CHANGELOG"]);
  expect(parents[0].metadata[OMP_KEYS.auto]).toBe(true);
  expect((await show(a)).issue.metadata[OMP_KEYS.session]).toBeUndefined();
  expect(app.list().find(phase => phase.name === "Inbox")!.tasks.map(task => task.content)).toContain("update CHANGELOG");
});

test("a plan mixing a plain item and a ticket item creates a child for the plain item only", async () => {
  const app = await begin();
  const a = await issue("Ticket A");
  const before = await total();
  const init = await app.call({ op: "init", items: ["update the docs", `v2test#${a}: write the script`] });
  expect(init.isError).toBeUndefined();
  expect(await total()).toBe(before + 2); // the automatic parent and the plain item's child
  const parents = await sessionParents(app.sid);
  expect(parents).toHaveLength(1);
  expect(titles(await show(parents[0].qualified_id))).toEqual(["update the docs"]);
  expect((await show(a)).issue.metadata[OMP_KEYS.session]).toBeUndefined();
});

test("with /todo ref, items without a ref become children of it and named items stay on their tickets", async () => {
  const [parent, a] = [await issue("Umbrella"), await issue("Ticket A")];
  const app = await begin();
  await adopt(app, `v2test#${parent}`);
  const before = await total();
  const result = await app.call({ op: "init", items: [`v2test#${a}: write the script`, "update the docs"] });
  expect(result.isError).toBeUndefined();
  expect(await total()).toBe(before + 1);
  expect(titles(await show(`v2test#${parent}`))).toEqual(["update the docs"]);
  expect((await show(a)).issue.metadata["todo.phase"]).toBeUndefined();
});

test("a non-last item of a ticket is done with a comment on the ticket; the last is done too, and the ticket stays open as completed", async () => {
  const app = await begin();
  const a = await issue("Ticket A");
  const [first, second] = [`v2test#${a}: write the script`, `v2test#${a}: bump the version`];
  await app.call({ op: "init", items: [first, second] });
  const done = await app.call({ op: "done", task: first });
  expect(done.isError).toBeUndefined();
  expect(resultText(done)).not.toContain("stays open; close it");
  expect(app.list()[0].tasks.map(task => task.status)).toEqual(["completed", "in_progress"]);
  expect((await show(a)).issue.status).toBe("open");
  expect(await todoStatusOf(a)).not.toBe("completed");
  expect(await labelsOf(a)).not.toContain("needs-review");
  let comments = await commentsOf(a);
  expect(comments).toHaveLength(1);
  expect(comments[0]).toContain("Todo item done");
  expect(comments[0]).toContain("write the script");
  expect(comments[0]).not.toContain("without a Kata close");
  const last = await app.call({ op: "done", task: second });
  expect(last.isError, resultText(last)).toBeUndefined();
  expect(resultText(last).split("\n").filter(line => line.startsWith("Kata: ")).at(-1)).toStartWith(`Kata: ticket v2test#${a} ("${second}") stays open; close it with kata close v2test#${a}`);
  expect(app.list()[0].tasks.map(task => task.status)).toEqual(["completed", "completed"]);
  const shown = (await show(a)).issue;
  expect(shown.status).toBe("open");
  expect(shown.metadata?.["todo.status"]).toBe("completed");
  expect(await labelsOf(a)).not.toContain("needs-review");
  comments = await commentsOf(a);
  expect(comments).toHaveLength(2);
  expect(comments[1]).toContain("bump the version");
  expect(await closesOf(a)).toHaveLength(0);
  // A close that follows changes nothing in the list, and a repeated call adds no comment.
  await closeRef(`v2test#${a}`, "second item check");
  expect((await app.call({ op: "done", task: second })).isError).toBeUndefined();
  expect(app.list()[0].tasks.map(task => task.status)).toEqual(["completed", "completed"]);
  expect(await commentsOf(a)).toHaveLength(2);
});

test("a ticket item done on its last open item stays completed when the session resumes, with no second comment", async () => {
  const app = await begin();
  const a = await issue("Ticket A");
  const item = `v2test#${a}: write the script`;
  await app.call({ op: "init", items: [item] });
  expect((await app.call({ op: "done", task: item })).isError).toBeUndefined();
  const saved = [...app.entries].reverse().find((entry: any) => entry.data?.named?.length)?.data.named;
  expect(saved.map((task: any) => task.status)).toEqual(["completed"]);
  const resumed = host({ sid: app.sid, entries: structuredClone(app.entries) });
  await resumed.event("session_start");
  await resumed.edit(app.list());
  expect(await commentsOf(a)).toHaveLength(1);
  expect(await labelsOf(a)).not.toContain("needs-review");
  expect((await show(a)).issue.status).toBe("open");
  expect(await todoStatusOf(a)).toBe("completed");
  const view = await resumed.call({ op: "view" });
  expect(resultText(view)).toContain("[X]");
});

test("the only item of a ticket is done while the ticket is open; an item removed and appended again once its ticket is closed is reported, not reopened", async () => {
  const app = await begin();
  const a = await issue("Ticket A");
  const item = `v2test#${a}: write the script`;
  const before = await total();
  const init = await app.call({ op: "init", items: [item] });
  expect(init.isError).toBeUndefined();
  const done = await app.call({ op: "done", task: item });
  expect(done.isError, resultText(done)).toBeUndefined();
  expect((await show(a)).issue.status).toBe("open");
  await closeRef(`v2test#${a}`, "ticket item check");
  expect((await app.call({ op: "rm", task: item })).isError).toBeUndefined();
  const reappended = await app.call({ op: "append", items: [item] });
  expect(reappended.isError).toBeUndefined();
  expect(notified(app, /already closed/i)).toBe(true);
  expect((await show(a)).issue.status).toBe("closed");
  expect(app.calls.some(c => c[0] === "reopen")).toBe(false);
  expect(await total()).toBe(before);
  expect(await sessionParents(app.sid)).toHaveLength(0);
});

test("a ticket item saved in a list edit as completed, without a close, comments on its ticket; the last open one marks the ticket completed, not needs-review", async () => {
  const app = await begin();
  const a = await issue("Ticket A");
  await app.call({ op: "init", items: [`v2test#${a}: write the script`, `v2test#${a}: bump the version`] });
  const phases = app.list();
  phases[0].tasks[0].status = "completed";
  await app.edit(phases);
  expect(await labelsOf(a)).not.toContain("needs-review");
  expect(await todoStatusOf(a)).not.toBe("completed");
  expect(await commentsOf(a)).toHaveLength(1);
  expect((await commentsOf(a))[0]).toContain("Todo item done");
  expect((await commentsOf(a))[0]).toContain("write the script");
  phases[0].tasks[1].status = "completed";
  await app.edit(phases);
  const comments = await commentsOf(a);
  expect(comments).toHaveLength(2);
  expect(comments[0]).toContain("write the script");
  expect(comments[1]).toContain("bump the version");
  expect(comments[1]).not.toContain("without a Kata close");
  expect(await labelsOf(a)).not.toContain("needs-review");
  expect(await todoStatusOf(a)).toBe("completed");
  expect((await show(a)).issue.status).toBe("open");
  expect(await closesOf(a)).toHaveLength(0);
});

test("completing the one item omp lists does not flag the ticket last while another item of it, never in omp's list, is still open", async () => {
  const app = await begin();
  const a = await issue("Ticket A");
  const [first, second] = [`v2test#${a}: write the script`, `v2test#${a}: bump the version`];
  await app.call({ op: "init", items: [first, second] });
  // A resumed session whose omp list never held the second item: the plan has it, omp's last-seen list does not. No list sequence
  // reaches it (a dropped item leaves the plan too), so the saved snapshot's memory of omp's list is edited.
  const entries = structuredClone(app.entries);
  for (const entry of entries) if (entry.data?.native?.prev) delete entry.data.native.prev[second];
  const resumed = host({ sid: app.sid, entries });
  await resumed.event("session_start");
  await resumed.edit([{ name: "Tasks", tasks: [{ content: first, status: "completed" }] }]);
  expect(await labelsOf(a)).not.toContain("needs-review");
  const comments = await commentsOf(a);
  expect(comments).toHaveLength(1);
  expect(comments[0]).toContain("Todo item done");
  expect(comments[0]).toContain("write the script");
  expect(comments[0]).not.toContain("without a Kata close");
  expect((await show(a)).issue.status).toBe("open");
  expect(await closesOf(a)).toHaveLength(0);
});

test("an unresolvable or closed ticket in the list is reported and creates nothing; a bare id names no ticket", async () => {
  const ghostApp = await begin();
  let before = await total();
  const ghost = await ghostApp.call({ op: "init", items: ["Plain item first", "v2test#zzzz: ghost work"] });
  expect(ghost.isError).toBeUndefined(); // omp's list takes it; the mirror into Kata fails
  expect(notified(ghostApp, /v2test#zzzz/)).toBe(true);
  // The mirror creates what it can: the plain item under an automatic parent, never the ghost's ticket.
  expect(await total()).toBe(before + 2);
  const ghostParents = await sessionParents(ghostApp.sid);
  expect(ghostParents).toHaveLength(1);
  expect(titles(await show(ghostParents[0].qualified_id))).toEqual(["Plain item first"]);

  const closedApp = await begin();
  const closed = await issue("Closed work"); await closeRef(closed, "closed-item-fixture");
  before = await total();
  const done = await closedApp.call({ op: "init", items: [`v2test#${closed}: more work`] });
  expect(done.isError).toBeUndefined();
  expect(notified(closedApp, /already closed/i)).toBe(true);
  expect(await total()).toBe(before);
  expect(await sessionParents(closedApp.sid)).toHaveLength(0);

  const bareApp = await begin();
  const open = await issue("Open work");
  const bare = await bareApp.call({ op: "init", items: [`${open}: bare id is only text`] });
  expect(bare.isError).toBeUndefined();
  expect((await show(open)).issue.owner).toBeUndefined();
  expect(await sessionParents(bareApp.sid)).toHaveLength(1);
});

test("drop and rm of an item that names a ticket only comment and leave it open", async () => {
  const app = await begin();
  const a = await issue("Ticket A");
  await app.call({ op: "init", items: [`v2test#${a}: first step`, `v2test#${a}: second step`] });
  const dropped = await app.call({ op: "drop", task: `v2test#${a}: first step` });
  expect(dropped.isError).toBeUndefined();
  expect(app.list()[0].tasks[0].status).toBe("abandoned");
  const removed = await app.call({ op: "rm", task: `v2test#${a}: second step` });
  expect(removed.isError).toBeUndefined();
  const shown = (await show(a)).issue;
  expect(shown.status).toBe("open");
  expect(shown.closed_reason).toBeFalsy();
  const comments = await commentsOf(a);
  expect(comments).toHaveLength(2);
  expect(comments[0]).toContain("dropped in omp's todo list");
  expect(comments[1]).toContain("removed from omp's todo list");
  expect(await closesOf(a)).toHaveLength(0);
});

test("an item that stops working a ticket resets its work state", async () => {
  const app = await begin();
  const a = await issue("Ticket A");
  await app.call({ op: "init", items: [`v2test#${a}: only step`] });
  expect((await show(a)).issue.metadata["todo.status"]).toBe("in_progress");
  await app.call({ op: "drop", task: `v2test#${a}: only step` });
  const dropped = (await show(a)).issue;
  expect(dropped.status).toBe("open");
  expect(dropped.metadata["todo.status"]).toBe("pending");
  expect(dropped.metadata["work.attention"]).toBe("ok");
  expect(dropped.metadata["work.attention_msg"]).toBeUndefined();
});

test("an item removed and appended again once its ticket is reopened is done again while the ticket is open", async () => {
  const app = await begin();
  const a = await issue("Ticket A");
  const item = `v2test#${a}: repeat step`;
  await app.call({ op: "init", items: [item] });
  await closeRef(`v2test#${a}`, "first close");
  expect((await app.call({ op: "done", task: item })).isError).toBeUndefined();
  expect((await show(a)).issue.status).toBe("closed");
  await kata(["reopen", a, "--json"]);
  expect((await app.call({ op: "rm", task: item })).isError).toBeUndefined();
  const again = await app.call({ op: "append", items: [item] });
  expect(again.isError).toBeUndefined();
  const second = await app.call({ op: "done", task: item });
  if (second.isError) throw new Error(resultText(second));
  expect(resultText(second)).toContain("stays open; close it");
  expect((await show(a)).issue.status).toBe("open");
  expect(await todoStatusOf(a)).toBe("completed");
  expect(await closesOf(a)).toHaveLength(1);
});

test("a ticket another writer owns or that closed meanwhile is reported, never a fallback or a reopen", async () => {
  const app = await begin();
  const foreign = await issue("Foreign work"); await kata(["claim", foreign, "--as", "someone-else", "--json"]);
  const before = await total();
  expect((await app.call({ op: "init", items: [`v2test#${foreign}: take it over`] })).isError).toBeUndefined();
  expect(notified(app, /someone-else|not owned/)).toBe(true);
  expect(await total()).toBe(before);
  expect((await show(foreign)).issue.owner).toBe("someone-else");

  const late = await begin();
  const a = await issue("Ticket A");
  await late.call({ op: "init", items: [`v2test#${a}: first step`, `v2test#${a}: second step`] });
  await closeRef(`v2test#${a}`, "closed-meanwhile");
  const restart = await late.call({ op: "start", task: `v2test#${a}: second step` });
  expect(restart.isError).toBeUndefined();
  expect(notified(late, /already closed/i)).toBe(true);
  expect((await late.call({ op: "done", task: `v2test#${a}: first step` })).isError).toBeUndefined();
  expect((await show(a)).issue.status).toBe("closed");
  expect(late.calls.some(c => c[0] === "reopen")).toBe(false);
  expect(await commentsOf(a)).toHaveLength(0);
});

test("done on the last item of a ticket with open children is accepted and leaves the ticket open, never closing it", async () => {
  const app = await begin();
  const umbrella = await issue("Umbrella");
  await issue("Child work", { parent: umbrella });
  await app.call({ op: "init", items: [`v2test#${umbrella}: finish the umbrella`] });
  const done = await app.call({ op: "done", task: `v2test#${umbrella}: finish the umbrella` });
  expect(done.isError, resultText(done)).toBeUndefined();
  expect(app.list()[0].tasks[0].status).toBe("completed");
  expect((await show(umbrella)).issue.status).toBe("open");
  expect(await todoStatusOf(umbrella)).toBe("completed");
  expect(await commentsOf(umbrella)).toHaveLength(1);
  expect(await closesOf(umbrella)).toHaveLength(0);
});

test("a claimed ticket that is the plan parent: its item is done without marking it completed while a plain child is open; the ticket stays open and claimed", async () => {
  const app = await begin();
  const ticket = await issue("Claimed ticket"); await kata(["claim", ticket, "--json"]);
  await app.event("tool_result", { toolName: "bash", input: { command: `kata claim v2test#${ticket}` }, isError: false, details: { exitCode: 0 } });
  const item = `v2test#${ticket}: write the greeting`;
  const init = await app.call({ op: "init", items: [item, "Add the ignore file"] });
  expect(init.isError, resultText(init)).toBeUndefined();
  expect(titles(await show(ticket))).toEqual(["Add the ignore file"]);
  const last = await app.call({ op: "done", task: item });
  expect(last.isError, resultText(last)).toBeUndefined();
  expect(stays(resultText(last))).toHaveLength(0);
  const shown = (await show(ticket)).issue;
  expect(shown.status).toBe("open");
  expect(shown.owner).toBeTruthy();
  expect(shown.metadata?.["todo.status"]).not.toBe("completed");
  expect(await commentsOf(ticket)).toHaveLength(1);
  expect(await closesOf(ticket)).toHaveLength(0);
  const plain = await app.call({ op: "done", task: "Add the ignore file" });
  expect(plain.isError).toBe(true);
  expect(resultText(plain)).toContain("Close it first");
});

test("a task delegated to an item that names a ticket works that ticket and creates no issue", async () => {
  const app = await begin();
  const a = await issue("Ticket A");
  const item = `v2test#${a}: write the widget parser`;
  await app.call({ op: "init", items: [item] });
  const before = await total();
  await app.event("tool_call", { toolName: "task", toolCallId: "named-item", input: { name: "Parser", task: `Work v2test#${a} and report back.` } });
  await app.emit("task:subagent:lifecycle", { id: "named-item", status: "started", sessionFile: `${scratch}/named-item.jsonl`, parentToolCallId: "named-item", index: 0 });
  expect(await total()).toBe(before);
  expect(await sessionParents(app.sid)).toHaveLength(1); // the delegated ticket itself
  const refused = await app.call({ op: "done", task: item });
  expect(refused.isError).toBe(true);
  expect(refused.content[0].text).toMatch(/delegated/i);
  expect(app.list()[0].tasks[0].status).toBe("in_progress");
});

test("when a delegate closes the ticket an item names, no reminder is due and done on its item is no error and leaves no comment", async () => {
  const app = await begin();
  const a = await issue("Ticket A");
  const item = `v2test#${a}: write the gadget parser`;
  await app.call({ op: "init", items: [item] });
  await app.event("tool_call", { toolName: "task", toolCallId: "follow", input: { name: "Parser", task: `Finish v2test#${a} and close it.` } });
  await app.emit("task:subagent:lifecycle", { id: "follow", status: "started", sessionFile: `${scratch}/follow.jsonl`, parentToolCallId: "follow", index: 0 });
  await closeRef(`v2test#${a}`, "delegate-closed-it");
  expect(await app.event("session_stop", { messages: [] })).toBeUndefined();
  expect((await app.call({ op: "done", task: item })).isError).toBeUndefined();
  expect(app.list()[0].tasks.map(task => task.status)).toEqual(["completed"]);
  expect(await commentsOf(a)).toHaveLength(0);
});

test("a ticket named by two open items is not delegated: its delegate would close the ticket under the other item", async () => {
  const app = await begin();
  const a = await issue("Ticket A");
  await app.call({ op: "init", items: [`v2test#${a}: write the gadget parser`, `v2test#${a}: document the gadget parser`] });
  const input = { name: "Parser", task: `Finish v2test#${a} and close it.` };
  expect(await app.event("tool_call", { toolName: "task", toolCallId: "shared", input })).toMatchObject({ block: true, reason: expect.stringContaining("other open plan items name it") });
  expect((await show(a)).issue.metadata?.[OMP_KEYS.subagent]).toBeUndefined();
});

test("an item whose ticket was closed wontfix elsewhere is done without a refusal or a comment", async () => {
  const app = await begin();
  const a = await issue("Ticket A");
  const item = `v2test#${a}: only step`;
  await app.call({ op: "init", items: [item] });
  await kata(["close", a, "--wontfix", "--message", "Closed by someone else because this work is no longer wanted by anyone here.", "--json"]);
  const done = await app.call({ op: "done", task: item });
  expect(done.isError).toBeUndefined();
  expect(app.list()[0].tasks[0].status).toBe("completed");
  expect(await commentsOf(a)).toHaveLength(0);
  expect((await show(a)).issue.closed_reason).toBe("wontfix");
});

test("init refuses a plan with open tasks left out, naming them, and writes nothing to Kata", async () => {
  const app = host(); await app.event("session_start"); const parent = await app.init(["Started task", "Waiting task", "Pending task"]);
  await app.call({ op: "start", task: "Waiting task" });
  const before = await show(parent);
  const result = await app.call({ op: "init", items: ["Brand new task"] });
  expect(result.isError).toBe(true);
  const text = result.content[0].text;
  for (const title of ["Started task", "Waiting task", "Pending task"]) expect(text).toContain(title);
  expect(text).toContain("todo drop");
  expect(await show(parent)).toEqual(before);
  expect(app.list()[0].tasks.map(task => task.content)).toEqual(["Started task", "Waiting task", "Pending task"]);
});

test("init goes through when the new list keeps every open task", async () => {
  const app = host(); await app.event("session_start"); const parent = await app.init(["One", "Two"]);
  const result = await app.call({ op: "init", items: ["One", "Two", "Three"] });
  expect(result.isError, result.content[0].text).toBeUndefined();
  const children = (await show(parent)).children;
  expect(children.map((c: any) => c.title).sort()).toEqual(["One", "Three", "Two"]);
  expect(children.every((c: any) => c.status === "open")).toBe(true);
});

test("init names only the open tasks the new list leaves out", async () => {
  const app = host(); await app.event("session_start"); const parent = await app.init(["One", "Two", "Three"]);
  const before = await show(parent);
  const result = await app.call({ op: "init", items: ["One", "Four"] });
  expect(result.isError).toBe(true);
  // The first line is the refusal; the lines after it are omp's own summary of the unchanged list, which names every task.
  const text = result.content[0].text.split("\n")[0];
  expect(text).toContain("Two"); expect(text).toContain("Three");
  expect(text).not.toContain("One"); expect(text).not.toContain("Four");
  expect(await show(parent)).toEqual(before);
});

test("init that leaves out an open ticket item is not refused; the ticket stays open and gets one comment", async () => {
  const ticket = `v2test#${await issue("Named work")}`;
  const app = await begin();
  await app.call({ op: "init", items: [`${ticket}: do the named work`] });
  const result = await app.call({ op: "init", items: ["Something else"] });
  expect(result.isError).toBeUndefined();
  expect((await show(ticket)).issue.status).toBe("open");
  expect(await closesOf(ticket)).toHaveLength(0);
  const comments = await commentsOf(ticket);
  expect(comments).toHaveLength(1);
  expect(comments[0]).toContain("removed from omp's todo list");
});

test("init needs no drop once every task of the plan is closed", async () => {
  const ref = `v2test#${await issue()}`;
  const app = await begin();
  await adopt(app, ref);
  await app.call({ op: "init", items: ["Only task"] });
  const child = (await show(ref)).children.find((c: any) => c.title === "Only task");
  await closeRef(`v2test#${child.short_id}`, "only task check");
  expect((await app.call({ op: "done", task: "Only task" })).isError).toBeUndefined();
  const result = await app.call({ op: "init", items: ["Follow-up task"] });
  expect(result.isError, result.content[0].text).toBeUndefined();
  expect((await show(ref)).children.find((c: any) => c.title === "Follow-up task").status).toBe("open");
});

async function closedPlan(app: ReturnType<typeof host>) {
  await app.event("session_start");
  const parent = await app.init(["only step"]);
  expect((await app.done("only step")).isError).toBeUndefined();
  await app.event("session_stop");
  await eventually(async () => (await show(parent)).issue.status, "closed");
  return parent;
}

test("appending only ticket items, several at once, to a plan whose automatic parent is closed leaves the parent closed; an append that also creates a Plan task reopens it", async () => {
  const app = host({ execKata });
  const [a, b] = [await issue("Ticket A"), await issue("Ticket B")];
  const parent = await closedPlan(app);
  const before = await reopenings(parent), total0 = await total();
  const ticketOnly = await app.call({ op: "append", items: [`v2test#${a}: write the script`, `v2test#${b}: bump the version`], phase: "More" });
  expect(ticketOnly.isError).toBeUndefined();
  expect((await show(parent)).issue.status).toBe("closed");
  expect(await reopenings(parent)).toBe(before);
  expect(await total()).toBe(total0);
  expect(app.list().find(phase => phase.name === "More")!.tasks.map(task => task.content)).toEqual([`v2test#${a}: write the script`, `v2test#${b}: bump the version`]);
  const mixed = await app.call({ op: "append", items: [`v2test#${a}: bump the version`, "plain step"], phase: "More" });
  expect(mixed.isError).toBeUndefined();
  expect((await show(parent)).issue.status).toBe("open");
  expect(titles(await show(parent))).toContain("plain step");
});

test("an init of only ticket items leaves a closed automatic parent closed", async () => {
  const app = host({ execKata });
  const a = await issue("Ticket A");
  const parent = await closedPlan(app);
  const before = await reopenings(parent);
  const result = await app.call({ op: "init", items: [`v2test#${a}: write the script`] });
  expect(result.isError, result.content[0].text).toBeUndefined();
  expect((await show(parent)).issue.status).toBe("closed");
  expect(await reopenings(parent)).toBe(before);
});

// What an older plugin version or a hand-back left on an issue the plugin later sees closed: blocked status, stuck flag and its message.
const stuck = async (ref: string) => {
  await kata(["meta", "set", ref, "todo.status", "blocked", "--json"]);
  await kata(["meta", "set", ref, "work.attention", "stuck", "--json"]);
  await kata(["meta", "set", ref, "work.attention_msg", "Waiting on review", "--json"]);
};

test("a ticket item whose ticket the agent closed in Kata, still blocked and stuck, ends completed and ok at the next todo call", async () => {
  const app = await begin();
  const a = await issue("Ticket A");
  const item = `v2test#${a}: only step`;
  await app.call({ op: "init", items: [item] });
  await stuck(a);
  await closeRef(`v2test#${a}`, "closed outside the list");
  expect((await app.call({ op: "done", task: item })).isError).toBeUndefined();
  const metadata = (await show(a)).issue.metadata;
  expect(metadata).toMatchObject({ "todo.status": "completed", "work.attention": "ok" });
  expect(metadata["work.attention_msg"]).toBeUndefined();
});

test("a ticket item whose ticket was closed as wontfix ends abandoned", async () => {
  const app = await begin();
  const a = await issue("Ticket A");
  const item = `v2test#${a}: only step`;
  await app.call({ op: "init", items: [item] });
  await kata(["close", a, "--wontfix", "--message", "Not needed any more: the work is covered by another ticket already.", "--json"]);
  expect((await app.call({ op: "drop", task: item })).isError).toBeUndefined();
  expect((await show(a)).issue.metadata["todo.status"]).toBe("abandoned");
});

test("a plan item the agent closed in Kata, still blocked and stuck, ends completed and ok at the next todo call", async () => {
  const app = await begin();
  await app.call({ op: "init", items: ["update the docs"] });
  const [parent] = await sessionParents(app.sid);
  const child = (await show(parent.qualified_id)).children[0].short_id;
  await stuck(child);
  await closeRef(child, "closed outside the list");
  expect((await app.call({ op: "done", task: "update the docs" })).isError).toBeUndefined();
  const metadata = (await show(child)).issue.metadata;
  expect(metadata).toMatchObject({ "todo.status": "completed", "work.attention": "ok" });
  expect(metadata["work.attention_msg"]).toBeUndefined();
});

test("a plan item closed by a kata command in the lead's shell is cleared at once, without another todo call", async () => {
  const app = await begin();
  await app.call({ op: "init", items: ["update the docs"] });
  const [parent] = await sessionParents(app.sid);
  const child = (await show(parent.qualified_id)).children[0].short_id;
  await stuck(child);
  const ref = `v2test#${child}`;
  await closeRef(ref, "closed in the shell");
  await app.event("tool_result", { toolName: "bash", input: { command: `kata close ${ref} --done --message m --test t`, cwd }, content: [], isError: false });
  await eventually(async () => (await show(child)).issue.metadata["work.attention"], "ok");
  const metadata = (await show(child)).issue.metadata;
  expect(metadata["todo.status"]).toBe("completed");
  expect(metadata["work.attention_msg"]).toBeUndefined();
});

test("a ticket item the agent dropped, whose ticket a person closes later, is cleaned when the session starts again on the same plan", async () => {
  const app = await begin();
  const a = await issue("Ticket A");
  const item = `v2test#${a}: only step`;
  await app.call({ op: "init", items: [item, "update the docs"] });
  await app.call({ op: "drop", task: item });
  expect((await show(a)).issue.metadata["todo.status"]).toBe("pending");
  await kata(["meta", "set", a, "work.attention", "stuck", "--json"]);
  await kata(["meta", "set", a, "work.attention_msg", "Waiting on review", "--json"]);
  await kata(["meta", "set", a, "todo.status", "blocked", "--json"]);
  await closeRef(`v2test#${a}`, "closed by a person");
  await app.call({ op: "done", task: "update the docs" });
  expect((await show(a)).issue.metadata["todo.status"]).toBe("blocked");
  const resumed = host({ sid: app.sid, entries: JSON.parse(JSON.stringify(app.entries)) });
  await resumed.event("session_start");
  await resumed.call({ op: "view" });
  await eventually(async () => (await show(a)).issue.metadata["todo.status"], "completed");
  const metadata = (await show(a)).issue.metadata;
  expect(metadata).toMatchObject({ "todo.status": "completed", "work.attention": "ok" });
  expect(metadata["work.attention_msg"]).toBeUndefined();
});

const stays = (text: string) => text.split("\n").filter(line => line.includes("stays open; close it"));
const statusWrites = (app: { calls: string[][] }, ref: string, value: string) => app.calls.filter(c => metaWrite(c, "todo.status", ref)?.includes(value));

test("done on a ticket's last item leaves the attention an agent or a person set on the ticket as it was", async () => {
  const app = await begin();
  const a = await issue("Ticket A");
  const item = `v2test#${a}: write the script`;
  await app.call({ op: "init", items: [item] });
  await kata(["meta", "set", a, "work.attention", "needs-human", "--json"]);
  await kata(["meta", "set", a, "work.attention_msg", "PR awaiting review", "--json"]);
  const done = await app.call({ op: "done", task: item });
  expect(done.isError, resultText(done)).toBeUndefined();
  const metadata = (await show(a)).issue.metadata;
  expect(metadata["todo.status"]).toBe("completed");
  expect(metadata["work.attention"]).toBe("needs-human");
  expect(metadata["work.attention_msg"]).toBe("PR awaiting review");
});

test("done on an item whose ticket another actor holds is refused, and a /todo completion of it comments nothing", async () => {
  const app = await begin();
  const [a, b] = [await issue("Ticket A"), await issue("Ticket B")];
  const [first, second] = [`v2test#${a}: write the script`, `v2test#${b}: bump the version`];
  await app.call({ op: "init", items: [first, second] });
  await kata(["claim", b, "--as", "someone-else", "--json"]);
  const refused = await app.call({ op: "done", task: second });
  expect(refused.isError).toBe(true);
  expect(resultText(refused)).toContain(`v2test#${b}`);
  expect(app.list()[0].tasks[1].status).toBe("pending");
  const phases = app.list();
  phases[0].tasks[1].status = "completed";
  await app.edit(phases);
  expect(await commentsOf(b)).toHaveLength(0);
  expect(await todoStatusOf(b)).not.toBe("completed");
});

test("a ticket the agent closed before done is no error: the item is simply completed", async () => {
  const app = await begin();
  const a = await issue("Ticket A");
  const item = `v2test#${a}: write the script`;
  await app.call({ op: "init", items: [item] });
  await closeRef(`v2test#${a}`, "closed before done");
  const done = await app.call({ op: "done", task: item });
  expect(done.isError, resultText(done)).toBeUndefined();
  expect(app.list()[0].tasks[0].status).toBe("completed");
  expect(stays(resultText(done))).toHaveLength(0);
  expect((await show(a)).issue.status).toBe("closed");
});

test("a write conflict on the ticket's todo.status is read again once and the mark lands", async () => {
  let conflicts = 0;
  const app = host({ before: (args: string[]) => metaWrite(args, "todo.status")?.includes("completed") && conflicts++ === 0 ? revisionConflict() : undefined });
  await app.event("session_start");
  const a = await issue("Ticket A");
  const item = `v2test#${a}: write the script`;
  await app.call({ op: "init", items: [item] });
  const done = await app.call({ op: "done", task: item });
  expect(done.isError, resultText(done)).toBeUndefined();
  expect(conflicts).toBe(2);
  expect(await todoStatusOf(a)).toBe("completed");
});

test("an item done, started again and done again takes the full path the second time", async () => {
  const app = await begin();
  const a = await issue("Ticket A");
  const item = `v2test#${a}: write the script`;
  await app.call({ op: "init", items: [item] });
  const first = await app.call({ op: "done", task: item });
  expect(stays(resultText(first))).toHaveLength(1);
  expect(await todoStatusOf(a)).toBe("completed");
  const restart = await app.call({ op: "start", task: item });
  expect(restart.isError, resultText(restart)).toBeUndefined();
  expect(await todoStatusOf(a)).toBe("in_progress");
  const second = await app.call({ op: "done", task: item });
  expect(second.isError, resultText(second)).toBeUndefined();
  expect(stays(resultText(second))).toHaveLength(1);
  expect(await todoStatusOf(a)).toBe("completed");
  expect(app.list()[0].tasks[0].status).toBe("completed");
  expect(await commentsOf(a)).toHaveLength(1);
});

test("when the result of the done on a ticket's last item returns, Kata already shows the ticket completed, with the line; a later result has no line", async () => {
  const app = await begin();
  const a = await issue("Ticket A");
  const item = `v2test#${a}: write the script`;
  await app.call({ op: "init", items: [item] });
  const release = app.holdReplace();
  const done = await app.call({ op: "done", task: item });
  expect(done.isError, resultText(done)).toBeUndefined();
  expect(stays(resultText(done))).toEqual([expect.stringContaining(`Kata: ticket v2test#${a} ("${item}") stays open; close it with kata close v2test#${a}`)]);
  expect(await todoStatusOf(a)).toBe("completed");
  expect(await commentsOf(a)).toHaveLength(1);
  release(); await app.settled();
  const later = await app.call({ op: "append", items: ["Another step"] });
  expect(stays(resultText(later))).toHaveLength(0);
});

test("a /todo completion of the last item gives no line to a later model call's result", async () => {
  const app = await begin();
  const a = await issue("Ticket A");
  const item = `v2test#${a}: write the script`;
  await app.call({ op: "init", items: [item] });
  const phases = app.list();
  phases[0].tasks[0].status = "completed";
  await app.edit(phases);
  expect(await todoStatusOf(a)).toBe("completed");
  const later = await app.call({ op: "append", items: ["Another step"] });
  expect(stays(resultText(later))).toHaveLength(0);
});

test("done on two items of one ticket in one call gives one line and one todo.status write", async () => {
  const app = await begin();
  const a = await issue("Ticket A");
  const [first, second] = [`v2test#${a}: write the script`, `v2test#${a}: bump the version`];
  await app.call({ op: "init", items: [first, second] });
  const done = await app.call({ op: "done", task: [first, second] });
  expect(done.isError, resultText(done)).toBeUndefined();
  expect(stays(resultText(done))).toHaveLength(1);
  expect(statusWrites(app, a, "completed")).toHaveLength(1);
  expect(await todoStatusOf(a)).toBe("completed");
});

test("an item set back to pending after its ticket was marked completed resets the ticket's todo.status", async () => {
  const app = await begin();
  const a = await issue("Ticket A");
  const item = `v2test#${a}: write the script`;
  await app.call({ op: "init", items: [item] });
  expect((await app.call({ op: "done", task: item })).isError).toBeUndefined();
  expect(await todoStatusOf(a)).toBe("completed");
  const phases = app.list();
  phases[0].tasks[0].status = "pending";
  await app.edit(phases);
  expect(await todoStatusOf(a)).toBe("pending");
  expect((await show(a)).issue.status).toBe("open");
});

test("a delegate's done on the last item of the ticket it was assigned is refused until it closes the ticket; its prompt rule says so", async () => {
  const app = await begin();
  const a = await issue("Ticket A");
  const item = `v2test#${a}: write the widget parser`;
  await app.call({ op: "init", items: [item] });
  await app.event("tool_call", { toolName: "task", toolCallId: "own-ticket", input: { name: "Parser", task: `Work v2test#${a} and report back.` } });
  const sessionFile = `${scratch}/own-ticket.jsonl`;
  await app.emit("task:subagent:lifecycle", { id: "own-ticket", status: "started", sessionFile, parentToolCallId: "own-ticket", index: 0 });
  const worker = host({ sessionFile, agent: { kind: "sub", id: "own-ticket", parentId: app.ctx.agent.id } });
  await worker.event("session_start");
  const init = await worker.call({ op: "init", items: [`v2test#${a}: parse the widgets`] });
  expect(init.isError, resultText(init)).toBeUndefined();
  const refused = await worker.call({ op: "done", task: `v2test#${a}: parse the widgets` });
  expect(refused.isError).toBe(true);
  expect(resultText(refused)).toContain("Close the ticket first");
  expect(await todoStatusOf(a)).not.toBe("completed");
});

const allStatusWrites = (calls: string[][]) => calls.flatMap(c => { const value = metaWrite(c, "todo.status"); return value === undefined ? [] : [JSON.parse(value)]; });
const claimedParent = async () => {
  const app = await begin();
  const ticket = await issue("Claimed ticket"); await kata(["claim", ticket, "--json"]);
  await app.event("tool_result", { toolName: "bash", input: { command: `kata claim v2test#${ticket}` }, isError: false, details: { exitCode: 0 } });
  return { app, ticket, item: `v2test#${ticket}: write the greeting` };
};

test("done on two items of one ticket, the first in progress, keeps the ticket's attention and writes its todo.status once", async () => {
  const app = await begin();
  const a = await issue("Ticket A");
  const [first, second] = [`v2test#${a}: write the script`, `v2test#${a}: bump the version`];
  await app.call({ op: "init", items: [first, second] });
  await kata(["meta", "set", a, "work.attention", "needs-human", "--json"]);
  await kata(["meta", "set", a, "work.attention_msg", "PR awaiting review", "--json"]);
  const from = app.calls.length;
  const done = await app.call({ op: "done", task: [first, second] });
  expect(done.isError, resultText(done)).toBeUndefined();
  const metadata = (await show(a)).issue.metadata;
  expect(metadata["work.attention"]).toBe("needs-human");
  expect(metadata["work.attention_msg"]).toBe("PR awaiting review");
  expect(allStatusWrites(app.calls.slice(from))).toEqual(["completed"]);
});

test("done on a plan-parent ticket's in-progress item, with a plain child open, keeps the ticket's attention", async () => {
  const { app, ticket, item } = await claimedParent();
  await app.call({ op: "init", items: [item, "Add the ignore file"] });
  await kata(["meta", "set", ticket, "work.attention_msg", "PR awaiting review", "--json"]);
  const done = await app.call({ op: "done", task: item });
  expect(done.isError, resultText(done)).toBeUndefined();
  expect((await show(ticket)).issue.metadata["work.attention_msg"]).toBe("PR awaiting review");
});

test("a plan-parent ticket whose item is done is marked completed once its last plain child closes, with no line", async () => {
  const { app, ticket, item } = await claimedParent();
  await app.call({ op: "init", items: [item, "Add the ignore file"] });
  expect((await app.call({ op: "done", task: item })).isError).toBeUndefined();
  expect(await todoStatusOf(ticket)).not.toBe("completed");
  await closeRef(await childRef(`v2test#${ticket}`, "Add the ignore file"), "child done");
  const last = await app.call({ op: "done", task: "Add the ignore file" });
  expect(last.isError, resultText(last)).toBeUndefined();
  expect(stays(resultText(last))).toHaveLength(0);
  expect(await todoStatusOf(ticket)).toBe("completed");
  expect((await show(ticket)).issue.status).toBe("open");
});

test("a /todo completion gives no line to the model's next call, even when that call comes before the pass finished", async () => {
  const app = await begin();
  const a = await issue("Ticket A");
  const item = `v2test#${a}: write the script`;
  await app.call({ op: "init", items: [item] });
  const release = app.holdReplace();
  const phases = app.list();
  phases[0].tasks[0].status = "completed";
  await app.edit(phases);
  // The call waits for the held pass up to the apply bound; what it shows after that wait is the claim, not how long the wait is.
  let later: any;
  await quick(async () => { later = await app.call({ op: "append", items: ["Another step"] }); })();
  expect(stays(resultText(later))).toHaveLength(0);
  release(); await app.settled();
  expect(stays(resultText(await app.call({ op: "view" })))).toHaveLength(0);
  expect(await todoStatusOf(a)).toBe("completed");
});

test("done on a ticket's earlier item is not checked against the ticket's holder; its last item is refused with what to do", async () => {
  const app = await begin();
  const a = await issue("Ticket A");
  const [first, second] = [`v2test#${a}: write the script`, `v2test#${a}: bump the version`];
  await app.call({ op: "init", items: [first, second] });
  await kata(["claim", a, "--as", "someone-else", "--force", "--json"]);
  const early = await app.call({ op: "done", task: first });
  expect(early.isError, resultText(early)).toBeUndefined();
  const refused = await app.call({ op: "done", task: second });
  expect(refused.isError).toBe(true);
  expect(resultText(refused)).toContain("Leave the item open");
});

test("a delegate's close-first rule covers the ticket it was assigned, not another ticket of its plan", async () => {
  const app = await begin();
  const [a, b] = [await issue("Ticket A"), await issue("Ticket B")];
  await app.call({ op: "init", items: [`v2test#${a}: write the widget parser`] });
  await app.event("tool_call", { toolName: "task", toolCallId: "scoped", input: { name: "Parser", task: `Work v2test#${a} and report back.` } });
  const sessionFile = `${scratch}/scoped.jsonl`;
  await app.emit("task:subagent:lifecycle", { id: "scoped", status: "started", sessionFile, parentToolCallId: "scoped", index: 0 });
  const worker = host({ sessionFile, agent: { kind: "sub", id: "scoped", parentId: app.ctx.agent.id } });
  await worker.event("session_start");
  const other = `v2test#${b}: parse the extras`;
  expect((await worker.call({ op: "init", items: [other] })).isError).toBeUndefined();
  const done = await worker.call({ op: "done", task: other });
  expect(done.isError, resultText(done)).toBeUndefined();
});

test("a delegate's done on a ticket it was not assigned tells the delegate to leave the close to the lead, and tells the lead the ticket is still open", async () => {
  const app = await begin();
  const [a, b] = [await issue("Ticket A"), await issue("Ticket B")];
  await app.call({ op: "init", items: [`v2test#${a}: write the widget parser`] });
  await app.event("tool_call", { toolName: "task", toolCallId: "foreign-done", input: { name: "Parser", task: `Work v2test#${a} and report back.` } });
  const sessionFile = `${scratch}/foreign-done.jsonl`;
  await app.emit("task:subagent:lifecycle", { id: "Parser", status: "started", sessionFile, parentToolCallId: "foreign-done", index: 0 });
  const worker = host({ sessionFile, agent: { kind: "sub", id: "Parser", parentId: app.ctx.agent.id } });
  await worker.event("session_start");
  const other = `v2test#${b}: parse the extras`;
  expect((await worker.call({ op: "init", items: [other] })).isError).toBeUndefined();
  const done = await worker.call({ op: "done", task: other });
  expect(done.isError, resultText(done)).toBeUndefined();
  expect(resultText(done)).toContain(`v2test#${b} ("${other}") stays open`);
  expect(resultText(done)).toMatch(/closing it to the lead/i);
  const again = await worker.call({ op: "append", items: ["Plain step"] });
  expect(again.isError, resultText(again)).toBeUndefined();
  expect(resultText(again)).not.toContain(`ticket v2test#${b} ("${other}") stays open`);
  const lead = await app.call({ op: "start", task: `v2test#${a}: write the widget parser` });
  expect(resultText(lead)).toContain(`subagent Parser marked ticket v2test#${b} ("${other}") done`);
  expect(resultText(lead)).toContain(`kata close v2test#${b} --done --message`);
  expect(resultText(lead)).toContain("--test '<command>'");
  expect((await show(b)).issue.status).toBe("open");
});

test("the lead's line about a delegate's done waits for a slow closed-ticket read twice and is sent unchecked on the third result", async () => {
  let slow = "";
  const stalled = holdKata(args => !!slow && args[0] === "show" && args.some(arg => arg.includes(slow)));
  const app = host({ before: stalled.before });
  await app.event("session_start");
  const [a, b] = [await issue("Ticket A"), await issue("Ticket B")];
  await app.call({ op: "init", items: [`v2test#${a}: write the widget parser`] });
  await app.event("tool_call", { toolName: "task", toolCallId: "slow-done", input: { name: "Parser", task: `Work v2test#${a} and report back.` } });
  const sessionFile = `${scratch}/slow-done.jsonl`;
  await app.emit("task:subagent:lifecycle", { id: "Parser", status: "started", sessionFile, parentToolCallId: "slow-done", index: 0 });
  const worker = host({ sessionFile, agent: { kind: "sub", id: "Parser", parentId: app.ctx.agent.id } });
  await worker.event("session_start");
  const other = `v2test#${b}: parse the extras`;
  await worker.call({ op: "init", items: [other] });
  expect((await worker.call({ op: "done", task: other })).isError).toBeUndefined();
  slow = b;
  const line = `subagent Parser marked ticket v2test#${b}`;
  const results: string[] = [];
  // The closed-ticket read waits at most the apply bound and the stalled read outlasts it, as the shipped one outlasts the shipped bound.
  await quick(async () => {
    for (let i = 0; i < 3; i++) results.push(resultText(await app.call({ op: "start", task: `v2test#${a}: write the widget parser` })));
  })();
  stalled.release();
  expect(results.map(text => text.includes(line))).toEqual([false, false, true]);
}, 60_000);

test("a delegate on a worker thread that marks a foreign ticket done has the lead told about it", async () => {
  const app = await begin();
  const [a, b] = [await issue("Ticket A"), await issue("Ticket B")];
  await app.call({ op: "init", items: [`v2test#${a}: write the widget parser`] });
  await app.event("tool_call", { toolName: "task", toolCallId: "worker-done", input: { name: "Parser", task: `Work v2test#${a} and report back.` } });
  const sessionFile = `${scratch}/worker-done.jsonl`, other = `v2test#${b}: parse the extras`;
  await app.emit("task:subagent:lifecycle", { id: "Parser", status: "started", sessionFile, parentToolCallId: "worker-done", index: 0 });
  const worker = new Worker(new URL("./omp-worker-delegate.ts", import.meta.url), { workerData: { binary, env, cwd, sessionFile, id: "Parser", parentId: app.ctx.agent.id, doneItem: other } } as any);
  const { promise: finished, resolve } = Promise.withResolvers<any>();
  worker.once("message", resolve);
  try {
    const message = await finished;
    expect(message.done).toContain("Leave closing it to the lead");
    expect(message.again).not.toContain("stays open");
  } finally { void worker.terminate(); }
  await eventually(async () => resultText(await app.call({ op: "start", task: `v2test#${a}: write the widget parser` })).includes(`subagent Parser marked ticket v2test#${b}`), true);
  expect((await show(b)).issue.status).toBe("open");
}, 30_000);

test("a ticket a worker-thread delegate left lands on its own record after the lead moved to another session", async () => {
  const app = await begin();
  const [a, b] = [await issue("Ticket A"), await issue("Ticket B")];
  await app.call({ op: "init", items: [`v2test#${a}: write the widget parser`] });
  const sessionFile = `${scratch}/moved-lead.jsonl`;
  await app.event("tool_call", { toolName: "task", toolCallId: "moved-lead", input: { name: "Parser", task: `Work v2test#${a} and report back.` } });
  await app.emit("task:subagent:lifecycle", { id: "Parser", status: "started", sessionFile, parentToolCallId: "moved-lead", index: 0 });
  const record = records.at(sessionKey(sessionFile, cwd))!;
  expect(record).toBeDefined();
  await app.switchSession(`${app.sid}-moved`);
  const worker = new Worker(new URL("./omp-worker-delegate.ts", import.meta.url), { workerData: { binary, env, cwd, sessionFile, id: "Parser", parentId: app.ctx.agent.id, doneItem: `v2test#${b}: parse the extras` } } as any);
  const { promise: finished, resolve } = Promise.withResolvers<any>();
  worker.once("message", resolve);
  try { await finished; } finally { void worker.terminate(); }
  await eventually(async () => describeRecord(record).left.map(left => left.ref), [`v2test#${b}`]);
}, 30_000);

// The lead's own session is left for another and the delegate keeps running on its worker thread: what it does lands on its own record.
async function leftBehind(name: string, id = "Parser") {
  const app = await begin();
  const a = await issue("Ticket A");
  await app.call({ op: "init", items: [`v2test#${a}: write the widget parser`] });
  const sessionFile = `${scratch}/${name}.jsonl`;
  await app.event("tool_call", { toolName: "task", toolCallId: name, input: { name: "Parser", task: `Work v2test#${a} and report back.` } });
  await app.emit("task:subagent:lifecycle", { id, status: "started", sessionFile, parentToolCallId: name, index: 0 });
  const record = records.at(sessionKey(sessionFile, cwd))!;
  expect(record).toBeDefined();
  const first = app.sid!;
  await app.switchSession(`${first}-${name}`);
  return { app, a, sessionFile, record, first, id };
}

test("a worker-thread delegate's tool use after the lead moved to another session is its own, so its later failure hands the ticket back instead of rolling it back", async () => {
  const { app, a, sessionFile, first } = await leftBehind("moved-tool");
  const channel = new BroadcastChannel("kata-plugin:omp-delegates:1");
  const { promise: reported, resolve: heard } = Promise.withResolvers<void>();
  channel.onmessage = event => { if (event.data?.kind === "ranTool" && event.data.id === "Parser") heard(); };
  const worker = new Worker(new URL("./omp-worker-delegate.ts", import.meta.url), { workerData: { binary, env, cwd, sessionFile, id: "Parser", parentId: app.ctx.agent.id } } as any);
  const { promise: ran, resolve: toolRan } = Promise.withResolvers<unknown>();
  worker.once("message", toolRan);
  try { await reported; await ran; } finally { void worker.terminate(); channel.close(); }
  // The main thread answers the worker's message on its own turn.
  await new Promise(resolve => setTimeout(resolve, 100));
  await app.switchSession(first, { resume: true });
  await app.emit("task:subagent:lifecycle", { id: "Parser", status: "failed", sessionFile });
  // A delegate that ran a tool did work: its failed exit hands the ticket back for review, where one that ran none is rolled back quietly.
  await app.call({ op: "append", items: ["Another step"] });
  await eventually(async () => (await labelsOf(a)).includes("needs-review"), true);
}, 30_000);

test("a main-thread subagent's tool use after the lead moved to another session is its own, so its later failure hands the ticket back for review", async () => {
  const { app, a, sessionFile, first } = await leftBehind("moved-main-tool");
  const child = host({ sessionFile, agent: { kind: "sub", id: "Parser", parentId: app.ctx.agent.id } });
  await child.event("session_start");
  await child.event("tool_call", { toolName: "read", input: { path: "README.md" } });
  await app.switchSession(first, { resume: true });
  await app.emit("task:subagent:lifecycle", { id: "Parser", status: "failed", sessionFile });
  await app.call({ op: "append", items: ["Another step"] });
  await eventually(async () => (await labelsOf(a)).includes("needs-review"), true);
}, 30_000);

test("a lifecycle exit after the lead moved to another session settles the delegate's own record", async () => {
  const { app, sessionFile, record, first } = await leftBehind("moved-exit");
  expect(describeRecord(record).ended).toBe(false);
  await app.emit("task:subagent:lifecycle", { id: "Parser", status: "completed", sessionFile });
  expect(describeRecord(record).ended).toBe(true);
  await app.switchSession(first, { resume: true });
  await app.call({ op: "append", items: ["Another step"] });
  await eventually(async () => describeRecord(record).settled, true);
}, 30_000);

test("a report event after the lead moved to another session is the delegate's own record's", async () => {
  const { app, record, id } = await leftBehind("moved-report", "Parser-moved-report");
  await app.emit("task:subagent:event", { id, event: { type: "message_end", message: { role: "assistant", content: [{ type: "text", text: "Parsed the widgets." }] } } });
  expect((record as any).report).toBe("Parsed the widgets.");
}, 30_000);

test("a lifecycle start for a session file another lead session's record holds goes on that record", async () => {
  const { app, record, sessionFile, first, id } = await leftBehind("moved-start", "Parser-moved-start");
  await app.emit("task:subagent:lifecycle", { id, status: "started", sessionFile, index: 0 });
  expect(records.at(sessionKey(sessionFile, cwd))).toBe(record);
  expect(describeRecord(record).leadSessionId).toBe(first);
  expect(records.inLifecycle(id).length).toBe(1);
}, 30_000);

test("an async job that finished while the lead was in another session exits that session's delegate", async () => {
  let recent: any[] = [];
  const app = host({ snapshot: () => ({ running: [], recent }) });
  await app.event("session_start");
  const a = await issue("Ticket A");
  await app.call({ op: "init", items: [`v2test#${a}: write the widget parser`] });
  const sessionFile = `${scratch}/moved-job.jsonl`;
  await app.event("tool_call", { toolName: "task", toolCallId: "moved-job", input: { name: "Parser", task: `Work v2test#${a} and report back.` } });
  await app.emit("task:subagent:lifecycle", { id: "Parser-moved-job", status: "started", sessionFile, parentToolCallId: "moved-job", index: 0 });
  const record = records.at(sessionKey(sessionFile, cwd))!;
  await app.switchSession(`${app.sid}-moved-job`);
  recent = [{ id: "Parser-moved-job", agentId: "Parser-moved-job", type: "task", status: "completed", endTime: Date.now() }];
  await app.event("tool_call", { toolName: "read", input: { path: "README.md" } });
  await eventually(async () => describeRecord(record).ended, true);
}, 30_000);

test("the lookup of a running record prefers the one the event's session file holds, and skips exited ones, and a restored record the lifecycle never started", async () => {
  const { record, sessionFile, id } = await leftBehind("moved-lookup", "Parser-moved-lookup");
  const key = sessionKey(sessionFile, cwd);
  expect(records.inLifecycle(id, key)).toEqual([record]);
  expect(records.inLifecycle("Nobody", key)).toEqual([]);
  expect(records.inLifecycle(id)).toEqual([record]);
});

test("a report between a revival's start and its wake reaches the live session's own record", async () => {
  const app = host(); await app.event("session_start");
  const ref = await app.init(["Implement gadget"]);
  await app.event("tool_call", { toolName: "task", toolCallId: "wake-gap", input: { tasks: [{ name: "Scout", agent: "scout", task: "Survey the repository layout and report the top-level directories." }] } });
  const lifecycle = { id: "Scout", agent: "scout", sessionFile: `${scratch}/wake-gap.jsonl`, parentToolCallId: "wake-gap", index: 0 };
  const report = (text: string) => ({ id: "Scout", event: { type: "message_end", message: { role: "assistant", content: [{ type: "text", text }] } } });
  await app.emit("task:subagent:lifecycle", { ...lifecycle, status: "started" });
  await app.emit("task:subagent:event", report("Top level: core, docs, plugins."));
  await app.emit("task:subagent:lifecycle", { ...lifecycle, status: "completed" });
  void app.emit("task:subagent:lifecycle", { ...lifecycle, status: "started" });
  await app.emit("task:subagent:event", report("Also scripts and tests."));
  await app.emit("task:subagent:lifecycle", { ...lifecycle, status: "completed" });
  await eventually(async () => (await show(ref)).comments?.filter((c: any) => c.body.includes("Also scripts and tests.")).length ?? 0, 1);
}, 30_000);

test("a start for a finished record of an earlier session is the live lead's to start", async () => {
  const { app, record, sessionFile, first, id } = await leftBehind("moved-finished-start", "Parser-moved-finished-start");
  const key = sessionKey(sessionFile, cwd);
  await app.emit("task:subagent:lifecycle", { id, status: "completed", sessionFile });
  await app.switchSession(first, { resume: true });
  await app.call({ op: "append", items: ["Another step"] });
  await eventually(async () => describeRecord(record).settled, true);
  await app.switchSession(`${first}-again`);
  await app.emit("task:subagent:lifecycle", { id, status: "started", sessionFile, index: 0 });
  expect(describeRecord(records.at(key)!).leadSessionId).not.toBe(first);
}, 30_000);

// The async-job rows the host's snapshot lists, and the task call's tool result that tells the adapter which job id a session's call started.
let clock = 0;
const nextStart = () => (clock = Math.max(Date.now(), clock + 1));
const jobBoard = () => ({ running: [] as any[], recent: [] as any[] });
// omp: a job id is the agent id, with `-N` when an earlier job is still registered under it; every progress id is the agent's name.
const launched = async (app: ReturnType<typeof host>, rows: ReturnType<typeof jobBoard>, call: string, jobId: string, agentId: string) => {
  rows.running.push({ id: jobId, agentId, type: "task", status: "running", startTime: nextStart() });
  await app.event("tool_result", { toolName: "task", toolCallId: call, isError: false, input: {}, content: [], details: { async: { state: "running", jobId, type: "task" }, progress: [{ id: "Parser" }] } });
};
const settleJob = (rows: ReturnType<typeof jobBoard>, jobId: string, agentId: string, status = "completed") => {
  const startTime = rows.running.find(row => row.id === jobId)?.startTime;
  rows.running = rows.running.filter(row => row.id !== jobId);
  rows.recent.push({ id: jobId, agentId, type: "task", status, startTime, endTime: Date.now() });
};

test("a completed job of the live session does not end another session's still-running record that shares its id", async () => {
  const rows = jobBoard();
  const app = host({ snapshot: () => rows });
  await app.event("session_start");
  const a = await issue("Ticket A");
  await app.call({ op: "init", items: [`v2test#${a}: write the widget parser`] });
  const spawn = async (name: string) => {
    const sessionFile = `${scratch}/${name}.jsonl`;
    await app.event("tool_call", { toolName: "task", toolCallId: name, input: { name: "Parser", task: `Work v2test#${a} and report back.` } });
    await app.emit("task:subagent:lifecycle", { id: "Parser-twin-job", status: "started", sessionFile, parentToolCallId: name, index: 0 });
    // The second job of the agent gets the suffixed id while the first is registered.
    await launched(app, rows, name, name.endsWith("-a") ? "Parser-twin-job" : "Parser-twin-job-2", "Parser-twin-job");
    return records.at(sessionKey(sessionFile, cwd))!;
  };
  const one = await spawn("twin-job-a");
  await app.switchSession(`${app.sid}-twin-job`);
  const two = await spawn("twin-job-b");
  settleJob(rows, "Parser-twin-job-2", "Parser-twin-job");
  await app.event("tool_call", { toolName: "read", input: { path: "README.md" } });
  await eventually(async () => describeRecord(two).ended, true);
  expect(describeRecord(one).ended).toBe(false);
  expect(records.inLifecycle("Parser-twin-job")).toEqual([one]);
}, 30_000);

test("a completed row of the live session's subagent whose own exit came first does not end another session's running twin", async () => {
  const rows = jobBoard();
  const app = host({ snapshot: () => rows });
  await app.event("session_start");
  await app.init(["Implement gizmo"]);
  const one = await spawnAs(app, "Parser-exit-first", "exit-first-a");
  await launched(app, rows, "exit-first-a", "Parser-exit-first", "Parser-exit-first");
  await app.switchSession(`${app.sid}-exit-first`);
  await app.init(["Implement another gizmo"]);
  const two = await spawnAs(app, "Parser-exit-first", "exit-first-b");
  await launched(app, rows, "exit-first-b", "Parser-exit-first-2", "Parser-exit-first");
  // omp delivers B's exit before B's completed row: no record of the live lead is running when the row arrives.
  await app.emit("task:subagent:lifecycle", { id: "Parser-exit-first", status: "completed", sessionFile: two.sessionFile });
  await eventually(async () => describeRecord(two.record).ended, true);
  settleJob(rows, "Parser-exit-first-2", "Parser-exit-first");
  await app.event("tool_call", { toolName: "read", input: { path: "README.md" } });
  await new Promise(resolve => setTimeout(resolve, 200));
  expect(describeRecord(one.record).ended).toBe(false);
  expect(records.inLifecycle("Parser-exit-first")).toEqual([one.record]);
}, 30_000);

test("a revived old session's subagent is ended by its own job row although the live session's running twin has the same agent name", async () => {
  const rows = jobBoard();
  const app = host({ snapshot: () => rows });
  await app.event("session_start");
  await app.init(["Implement gizmo"]);
  const one = await spawnAs(app, "Parser-own-row", "own-row-a");
  // omp: a job id is the agent id, with `-N` when the earlier job is still registered; every progress id is the agent's name.
  await launched(app, rows, "own-row-a", "Parser-own-row", "Parser-own-row");
  await app.switchSession(`${app.sid}-own-row`);
  await app.init(["Implement another gizmo"]);
  const two = await spawnAs(app, "Parser-own-row", "own-row-b");
  await launched(app, rows, "own-row-b", "Parser-own-row-2", "Parser-own-row");
  settleJob(rows, "Parser-own-row", "Parser-own-row");
  await app.event("tool_call", { toolName: "read", input: { path: "README.md" } });
  await eventually(async () => describeRecord(one.record).ended, true);
  expect(describeRecord(two.record).ended).toBe(false);
  expect(records.inLifecycle("Parser-own-row")).toEqual([two.record]);
}, 30_000);

test("a row whose id no task call of this process returned ends an old session's record, as it did before the ids were tracked", async () => {
  const rows = jobBoard();
  const app = host({ snapshot: () => rows });
  await app.event("session_start");
  await app.init(["Implement gizmo"]);
  const one = await spawnAs(app, "Parser-unknown", "unknown-a");
  await app.switchSession(`${app.sid}-unknown`);
  await app.init(["Implement another gizmo"]);
  // The live session's own job is known; the row of the old session's subagent is from before the plugin loaded.
  const two = await spawnAs(app, "Parser-unknown-b", "unknown-b");
  await launched(app, rows, "unknown-b", "Parser-unknown-b", "Parser-unknown-b");
  settleJob(rows, "Parser-unknown", "Parser-unknown");
  await app.event("tool_call", { toolName: "read", input: { path: "README.md" } });
  await eventually(async () => describeRecord(one.record).ended, true);
  expect(describeRecord(two.record).ended).toBe(false);
}, 30_000);

test("two rows naming one restored teammate record of the live session apply its exit once", async () => {
  const rows = jobBoard();
  const app = host({ snapshot: () => rows });
  await app.event("session_start");
  await app.init(["Implement gizmo"]);
  const one = await spawnAs(app, "Parser-fallback", "fallback-a");
  // The record left the lifecycle set without an exit (restored on resume): only the fallback lookup finds it.
  bus.exited("Parser-fallback", describeRecord(one.record).sessionId);
  (one.record as any).isTeammate = true; (one.record as any).state = "assigned";
  // A second apply to an exited idle teammate is queued behind the first: count what is queued.
  const queued: unknown[] = [];
  let held: unknown;
  Object.defineProperty(one.record, "queuedExit", { configurable: true, get: () => held, set: value => { if (value) queued.push(value); held = value; } });
  settleJob(rows, "Parser-fallback", "Parser-fallback");
  settleJob(rows, "Parser-fallback-2", "Parser-fallback");
  await app.event("tool_call", { toolName: "read", input: { path: "README.md" } });
  await eventually(async () => (one.record as any).exited !== undefined || (one.record as any).idled === true, true);
  await new Promise(resolve => setTimeout(resolve, 300));
  expect(queued).toEqual([]);
}, 30_000);

test("a row that already exited an idle teammate record exits it no more on a later sync", async () => {
  const rows = jobBoard();
  const app = host({ snapshot: () => rows });
  await app.event("session_start");
  const a = await issue("Ticket A");
  await app.call({ op: "init", items: [`v2test#${a}: write the widget parser`] });
  const sessionFile = `${scratch}/resync-a.jsonl`;
  await app.event("tool_call", { toolName: "task", toolCallId: "resync-a", input: { name: "Parser", task: `Work v2test#${a} and report back.` } });
  await app.emit("task:subagent:lifecycle", { id: "Parser-resync", status: "started", sessionFile, parentToolCallId: "resync-a", index: 0 });
  const one = { record: records.at(sessionKey(sessionFile, cwd))! };
  bus.exited("Parser-resync", describeRecord(one.record).sessionId);
  (one.record as any).isTeammate = true; (one.record as any).state = "assigned";
  const exits: unknown[] = [];
  let held: unknown;
  Object.defineProperty(one.record, "exited", { configurable: true, get: () => held, set: value => { if (value) exits.push(value); held = value; } });
  settleJob(rows, "Parser-resync", "Parser-resync");
  await app.event("tool_call", { toolName: "read", input: { path: "README.md" } });
  await eventually(async () => exits.length, 1);
  await new Promise(resolve => setTimeout(resolve, 300));
  // The row stays listed: later syncs see it again.
  await app.event("tool_call", { toolName: "read", input: { path: "README.md" } });
  await app.event("tool_call", { toolName: "read", input: { path: "README.md" } });
  await new Promise(resolve => setTimeout(resolve, 300));
  expect(exits.length).toBe(1);
}, 30_000);

test("a job id omp reuses for a later job exits an idle teammate record again, once", async () => {
  const rows = jobBoard();
  const app = host({ snapshot: () => rows });
  await app.event("session_start");
  const a = await issue("Ticket A");
  await app.call({ op: "init", items: [`v2test#${a}: write the widget parser`] });
  const sessionFile = `${scratch}/reused-row.jsonl`;
  await app.event("tool_call", { toolName: "task", toolCallId: "reused-row", input: { name: "Parser", task: `Work v2test#${a} and report back.` } });
  await app.emit("task:subagent:lifecycle", { id: "Parser-reused-row", status: "started", sessionFile, parentToolCallId: "reused-row", index: 0 });
  const record = records.at(sessionKey(sessionFile, cwd))!;
  bus.exited("Parser-reused-row", describeRecord(record).sessionId);
  (record as any).isTeammate = true; (record as any).state = "assigned";
  const exits: unknown[] = [];
  let held: unknown;
  Object.defineProperty(record, "exited", { configurable: true, get: () => held, set: value => { if (value) exits.push(value); held = value; } });
  const sync = async () => { await app.event("tool_call", { toolName: "read", input: { path: "README.md" } }); await new Promise(resolve => setTimeout(resolve, 300)); };
  rows.recent = [{ id: "Parser-reused-row", agentId: "Parser-reused-row", type: "task", status: "completed", startTime: Date.now(), endTime: Date.now() }];
  await sync();
  await eventually(async () => exits.length, 1);
  await sync();
  expect(exits.length).toBe(1);
  // The id is reused by a later job: its row is a new job.
  rows.recent = [{ id: "Parser-reused-row", agentId: "Parser-reused-row", type: "task", status: "completed", startTime: Date.now() + 5, endTime: Date.now() + 5 }];
  await sync();
  await sync();
  expect(exits.length).toBe(2);
}, 30_000);

test("the job identities kept per lead session are bounded: the oldest are dropped and fall back to the unknown-row rule", () => {
  const rows = Array.from({ length: bus.MAX_JOB_IDS + 10 }, (_, n) => ({ id: `bound-${n}`, startTime: n }));
  for (const row of rows) bus.noteJobs("bound-lead", new Set([bus.jobKey(row)]));
  expect(bus.jobOwners(rows[0]!)).toBeUndefined();
  expect(bus.jobOwners(rows[9]!)).toBeUndefined();
  expect(bus.jobOwners(rows[10]!)).toEqual(new Set(["bound-lead"]));
  expect(bus.jobOwners(rows.at(-1)!)).toEqual(new Set(["bound-lead"]));
});

test("a row belongs to a session only when its id and start time both match the recorded job", () => {
  bus.noteJobs("name-lead", new Set([bus.jobKey({ id: "Named-2", startTime: 5 })]));
  expect(bus.jobOwners({ id: "Named", agentId: "Named", startTime: 5 })).toBeUndefined();
  expect(bus.jobOwners({ id: "Named-2", agentId: "Named", startTime: 6 })).toBeUndefined();
  expect(bus.jobOwners({ id: "Named-2", agentId: "Named", startTime: 5 })).toEqual(new Set(["name-lead"]));
});

test("a record omp aborted at the lead's session switch takes no part in matching a later delegate with the same id", async () => {
  let recent: any[] = [];
  const app = host({ snapshot: () => ({ running: [], recent }) });
  await app.event("session_start");
  const a = await issue("Ticket A");
  await app.call({ op: "init", items: [`v2test#${a}: write the widget parser`] });
  const spawn = async (name: string) => {
    const sessionFile = `${scratch}/${name}.jsonl`;
    await app.event("tool_call", { toolName: "task", toolCallId: name, input: { name: "Parser", task: `Work v2test#${a} and report back.` } });
    await app.emit("task:subagent:lifecycle", { id: "Parser-aborted-twin", status: "started", sessionFile, parentToolCallId: name, index: 0 });
    return { sessionFile, record: records.at(sessionKey(sessionFile, cwd))! };
  };
  const one = await spawn("aborted-twin-a");
  await app.switchSession(`${app.sid}-aborted-twin`);
  await app.emit("task:subagent:lifecycle", { id: "Parser-aborted-twin", status: "aborted", sessionFile: one.sessionFile });
  expect(describeRecord(one.record)).toMatchObject({ ended: true, settled: false });
  const two = await spawn("aborted-twin-b");
  expect(records.inLifecycle("Parser-aborted-twin")).toEqual([two.record]);
  recent = [{ id: "Parser-aborted-twin", agentId: "Parser-aborted-twin", type: "task", status: "completed", endTime: Date.now() }];
  await app.event("tool_call", { toolName: "read", input: { path: "README.md" } });
  await eventually(async () => describeRecord(two.record).ended, true);
}, 30_000);

const text = (value: string) => ({ type: "message_end", message: { role: "assistant", content: [{ type: "text", text: value }] } });

test("a report without a session file, while the lead's queue still holds an old session's subagent's wake, reaches that subagent's record", async () => {
  let armed = false;
  const held = holdKata(() => armed);
  const app = host({ before: held.before });
  try {
    await app.event("session_start");
    const a = await issue("Ticket A");
    await app.call({ op: "init", items: [`v2test#${a}: write the widget parser`] });
    const sessionFile = `${scratch}/revival-gap.jsonl`;
    await app.event("tool_call", { toolName: "task", toolCallId: "revival-gap", input: { name: "Parser", task: `Work v2test#${a} and report back.` } });
    await app.emit("task:subagent:lifecycle", { id: "Parser-revival-gap", status: "started", sessionFile, parentToolCallId: "revival-gap", index: 0 });
    const record = records.at(sessionKey(sessionFile, cwd))!;
    await app.switchSession(`${app.sid}-revival-gap`);
    await app.emit("task:subagent:lifecycle", { id: "Parser-revival-gap", status: "completed", sessionFile });
    armed = true;
    void app.emit("task:subagent:lifecycle", { id: "Parser-revival-gap", status: "started", sessionFile, index: 0 });
    await app.emit("task:subagent:event", { id: "Parser-revival-gap", event: text("Parsed after the revival.") });
    held.release();
    await eventually(async () => (record as any).report, "Parsed after the revival.");
  } finally { held.release(); }
}, 30_000);

test("the aborted twin of a running delegate with the same id takes none of its events", async () => {
  const app = host({ snapshot: () => ({ running: [], recent: [] }) });
  await app.event("session_start");
  const a = await issue("Ticket A");
  await app.call({ op: "init", items: [`v2test#${a}: write the widget parser`] });
  const spawn = async (name: string) => {
    const sessionFile = `${scratch}/${name}.jsonl`;
    await app.event("tool_call", { toolName: "task", toolCallId: name, input: { name: "Parser", task: `Work v2test#${a} and report back.` } });
    await app.emit("task:subagent:lifecycle", { id: "Parser-twin-report", status: "started", sessionFile, parentToolCallId: name, index: 0 });
    return { sessionFile, record: records.at(sessionKey(sessionFile, cwd))! };
  };
  const one = await spawn("twin-report-a");
  await app.switchSession(`${app.sid}-twin-report`);
  await app.emit("task:subagent:lifecycle", { id: "Parser-twin-report", status: "aborted", sessionFile: one.sessionFile });
  const two = await spawn("twin-report-b");
  await app.emit("task:subagent:event", { id: "Parser-twin-report", event: text("Twin B's report.") });
  expect((two.record as any).report).toBe("Twin B's report.");
  expect((one.record as any).report).toBeUndefined();
}, 30_000);

test("a record restored on resume, which saw no lifecycle start, gets the exit its async job's end reports", async () => {
  let recent: any[] = [];
  const app = host({ snapshot: () => ({ running: [], recent }) });
  await app.event("session_start");
  await app.init(["Implement gizmo"]);
  await app.event("tool_call", { toolName: "task", toolCallId: "restored-job", input: { tasks: [{ name: "Scout", agent: "scout", task: "Survey the repository layout and report the top-level directories." }] } });
  await app.emit("task:subagent:lifecycle", { id: "Scout", agent: "scout", sessionFile: `${scratch}/restored-job.jsonl`, parentToolCallId: "restored-job", index: 0, status: "started" });
  const record = records.at(sessionKey(`${scratch}/restored-job.jsonl`, cwd))!;
  bus.exited("Scout", describeRecord(record).sessionId);
  expect(records.inLifecycle("Scout")).toEqual([]);
  recent = [{ id: "Scout", agentId: "Scout", type: "task", status: "completed", endTime: Date.now() }];
  await app.event("tool_call", { toolName: "read", input: { path: "README.md" } });
  await eventually(async () => describeRecord(record).ended, true);
}, 30_000);

const spawnAs = async (app: ReturnType<typeof host>, id: string, name: string) => {
  const sessionFile = `${scratch}/${name}.jsonl`;
  await app.event("tool_call", { toolName: "task", toolCallId: name, input: { name: "Parser", task: "Survey the repository layout and report the top-level directories." } });
  await app.emit("task:subagent:lifecycle", { id, status: "started", sessionFile, parentToolCallId: name, index: 0 });
  return { sessionFile, record: records.at(sessionKey(sessionFile, cwd))! };
};

test("an exit without a session file lands on the one record in the lifecycle set, not on the live lead's record with the id", async () => {
  const app = host();
  await app.event("session_start");
  await app.init(["Implement gizmo"]);
  const one = await spawnAs(app, "Parser-nofile", "nofile-a");
  await app.switchSession(`${app.sid}-nofile`);
  await app.init(["Implement another gizmo"]);
  const two = await spawnAs(app, "Parser-nofile", "nofile-b");
  await app.emit("task:subagent:lifecycle", { id: "Parser-nofile", status: "completed", sessionFile: two.sessionFile });
  expect(records.inLifecycle("Parser-nofile")).toEqual([one.record]);
  const ended = describeRecord(two.record).ended;
  await app.emit("task:subagent:lifecycle", { id: "Parser-nofile", status: "failed" });
  await eventually(async () => describeRecord(one.record).ended, true);
  expect(describeRecord(two.record).ended).toBe(ended);
  expect(records.inLifecycle("Parser-nofile")).toEqual([]);
}, 30_000);

test("an exit without a session file, with several records in the lifecycle set, is applied to none and removes none while the others may still run", async () => {
  const log = path.join(mkdtempSync(path.join(os.tmpdir(), "omp-debug-")), "debug.log");
  process.env.KATA_OMP_DEBUG = log;
  const app = host();
  try {
    await app.event("session_start");
    await app.init(["Implement gizmo"]);
    const one = await spawnAs(app, "Parser-several", "several-a");
    await app.switchSession(`${app.sid}-several`);
    await app.init(["Implement another gizmo"]);
    const two = await spawnAs(app, "Parser-several", "several-b");
    await app.emit("task:subagent:lifecycle", { id: "Parser-several", status: "completed" });
    await eventually(async () => /lifecycle exit for Parser-several without a session file held: 2 records/.test(existsSync(log) ? readFileSync(log, "utf8") : ""), true);
    expect(describeRecord(one.record).ended).toBe(false);
    expect(describeRecord(two.record).ended).toBe(false);
    expect(records.inLifecycle("Parser-several")).toHaveLength(2);
  } finally { delete process.env.KATA_OMP_DEBUG; }
}, 30_000);

test("two subagents without a session file that share an id both leave the lifecycle set once both have exited", async () => {
  const app = host();
  await app.event("session_start");
  await app.init(["Implement gizmo"]);
  const one = await spawnAs(app, "Parser-pair", "pair-a");
  await app.switchSession(`${app.sid}-pair`);
  await app.init(["Implement another gizmo"]);
  const two = await spawnAs(app, "Parser-pair", "pair-b");
  await app.emit("task:subagent:lifecycle", { id: "Parser-pair", status: "completed" });
  expect(records.inLifecycle("Parser-pair")).toHaveLength(2);
  await app.emit("task:subagent:lifecycle", { id: "Parser-pair", status: "completed" });
  await eventually(async () => describeRecord(one.record).ended && describeRecord(two.record).ended, true);
  expect(records.inLifecycle("Parser-pair")).toEqual([]);
}, 30_000);

test("a file-less exit never ends the still-running one of two subagents sharing an id, even after the other has an exit with its file", async () => {
  const app = host();
  await app.event("session_start");
  await app.init(["Implement gizmo"]);
  const one = await spawnAs(app, "Parser-pending", "pending-a");
  await app.switchSession(`${app.sid}-pending`);
  await app.init(["Implement another gizmo"]);
  const two = await spawnAs(app, "Parser-pending", "pending-b");
  await app.emit("task:subagent:lifecycle", { id: "Parser-pending", status: "completed" });
  await new Promise(resolve => setTimeout(resolve, 200));
  expect(describeRecord(one.record).ended).toBe(false);
  expect(describeRecord(two.record).ended).toBe(false);
  expect(records.inLifecycle("Parser-pending")).toHaveLength(2);
  // One record's own exit, with its file: the earlier file-less exit can only have been the other's.
  await app.emit("task:subagent:lifecycle", { id: "Parser-pending", status: "completed", sessionFile: one.sessionFile });
  await eventually(async () => describeRecord(one.record).ended && describeRecord(two.record).ended, true);
  expect(records.inLifecycle("Parser-pending")).toEqual([]);
}, 30_000);

test("a completed job ends neither of two old sessions' records sharing its id until both jobs ended, then both, though the live session has a finished record with the id", async () => {
  let recent: any[] = [];
  const app = host({ snapshot: () => ({ running: [], recent }) });
  await app.event("session_start");
  await app.init(["Implement gizmo"]);
  const one = await spawnAs(app, "Parser-jobs", "jobs-a");
  await app.switchSession(`${app.sid}-jobs`);
  await app.init(["Implement another gizmo"]);
  const two = await spawnAs(app, "Parser-jobs", "jobs-b");
  await app.switchSession(`${app.sid}-jobs-third`);
  await app.init(["Implement a third gizmo"]);
  // The live session's twin has finished: no live-lead record with the id is running, so the old records are the row's.
  const live = await spawnAs(app, "Parser-jobs", "jobs-c");
  await app.emit("task:subagent:lifecycle", { id: "Parser-jobs", status: "completed", sessionFile: live.sessionFile });
  await eventually(async () => describeRecord(live.record).ended, true);
  // omp gives a second job of one agent a suffixed id.
  const job = { id: "Parser-jobs", agentId: "Parser-jobs", type: "task", status: "completed" }, second = { ...job, id: "Parser-jobs-2" };
  recent = [{ ...job, endTime: Date.now() }];
  await app.event("tool_call", { toolName: "read", input: { path: "README.md" } });
  await new Promise(resolve => setTimeout(resolve, 200));
  expect(describeRecord(one.record).ended).toBe(false);
  expect(describeRecord(two.record).ended).toBe(false);
  recent = [{ ...job, endTime: Date.now() }, { ...second, status: "failed", endTime: Date.now() }];
  await app.event("tool_call", { toolName: "read", input: { path: "README.md" } });
  await eventually(async () => describeRecord(one.record).ended && describeRecord(two.record).ended, true);
  expect(records.inLifecycle("Parser-jobs")).toEqual([]);
}, 30_000);

test("a completed row of the live lead's finished twin does not end a revived old session's record with its id", async () => {
  const rows = jobBoard();
  const app = host({ snapshot: () => rows });
  await app.event("session_start");
  await app.init(["Implement gizmo"]);
  const one = await spawnAs(app, "Reviewer-owned", "owned-a");
  await launched(app, rows, "owned-a", "Reviewer-owned", "Reviewer-owned");
  // A's Reviewer left the lifecycle set without a settled exit, so the switch keeps its record.
  bus.exited("Reviewer-owned", describeRecord(one.record).sessionId);
  await app.switchSession(`${app.sid}-owned`);
  await app.init(["Implement another gizmo"]);
  const two = await spawnAs(app, "Reviewer-owned", "owned-b");
  await launched(app, rows, "owned-b", "Reviewer-owned-2", "Reviewer-owned");
  await app.emit("task:subagent:lifecycle", { id: "Reviewer-owned", status: "completed", sessionFile: two.sessionFile });
  await eventually(async () => describeRecord(two.record).ended, true);
  // A's Reviewer is revived; its lifecycle exit is missed.
  bus.started("Reviewer-owned", describeRecord(one.record).sessionId);
  expect(records.inLifecycle("Reviewer-owned", describeRecord(one.record).sessionId)[0]).toBe(one.record);
  // Only the live twin's job settled: its row is the live session's, whatever record is running.
  settleJob(rows, "Reviewer-owned-2", "Reviewer-owned");
  await app.event("tool_call", { toolName: "read", input: { path: "README.md" } });
  await new Promise(resolve => setTimeout(resolve, 200));
  expect(records.inLifecycle("Reviewer-owned")).toEqual([one.record]);
  // The revived record's own job settles: that row ends it.
  settleJob(rows, "Reviewer-owned", "Reviewer-owned");
  await app.event("tool_call", { toolName: "read", input: { path: "README.md" } });
  await eventually(async () => records.inLifecycle("Reviewer-owned").length, 0);
}, 30_000);

test("a job id omp reuses for another session's job is that session's alone: the earlier session's revived record is not ended by it", async () => {
  const rows = jobBoard();
  const app = host({ snapshot: () => rows });
  await app.event("session_start");
  await app.init(["Implement gizmo"]);
  const one = await spawnAs(app, "Parser", "reuse-a");
  await launched(app, rows, "reuse-a", "Parser", "Parser");
  // A's job settles and is evicted by the switch; A's record left the lifecycle set without a settled exit.
  rows.running = [];
  bus.exited("Parser", describeRecord(one.record).sessionId);
  await app.switchSession(`${app.sid}-reuse`);
  await app.init(["Implement another gizmo"]);
  const two = await spawnAs(app, "Parser", "reuse-b");
  // omp hands the freed id to B's job.
  await launched(app, rows, "reuse-b", "Parser", "Parser");
  await app.emit("task:subagent:lifecycle", { id: "Parser", status: "completed", sessionFile: two.sessionFile });
  await eventually(async () => describeRecord(two.record).ended, true);
  // A's record is revived with no job row.
  bus.started("Parser", describeRecord(one.record).sessionId);
  expect(records.inLifecycle("Parser", describeRecord(one.record).sessionId)[0]).toBe(one.record);
  settleJob(rows, "Parser", "Parser");
  await app.event("tool_call", { toolName: "read", input: { path: "README.md" } });
  await new Promise(resolve => setTimeout(resolve, 200));
  expect(describeRecord(one.record).ended).toBe(false);
}, 30_000);

test("a mixed call's returned id that omp never registered is not recorded and does not take another session's row", async () => {
  const rows = jobBoard();
  const app = host({ snapshot: () => rows });
  await app.event("session_start");
  await app.init(["Implement gizmo"]);
  const one = await spawnAs(app, "Parser-nr", "never-a");
  await launched(app, rows, "never-a", "Parser-nr", "Parser-nr");
  bus.exited("Parser-nr", describeRecord(one.record).sessionId);
  await app.switchSession(`${app.sid}-never`);
  await app.init(["Implement another gizmo"]);
  const two = await spawnAs(app, "Parser-nr", "never-b");
  // Every async spawn of B's call failed to register; the result still names the agent id, which A's running job holds.
  await app.event("tool_result", { toolName: "task", toolCallId: "never-b", isError: true, input: {}, content: [], details: { async: { state: "running", jobId: "Parser-nr", type: "task" }, progress: [{ id: "Parser-nr" }] } });
  // A's record is revived with its job still running; the job settles.
  bus.started("Parser-nr", describeRecord(one.record).sessionId);
  settleJob(rows, "Parser-nr", "Parser-nr");
  await app.event("tool_call", { toolName: "read", input: { path: "README.md" } });
  await eventually(async () => records.inLifecycle("Parser-nr").filter(r => r !== two.record).length, 0);
  expect(records.inLifecycle("Parser-nr")).toEqual([two.record]);
}, 30_000);

test("a wake job that reuses an evicted id is unknown and ends the live session's revived record, whichever session held the id before", async () => {
  const rows = jobBoard();
  const app = host({ snapshot: () => rows });
  await app.event("session_start");
  await app.init(["Implement gizmo"]);
  const one = await spawnAs(app, "Parser-wr", "wake-reuse-a");
  await launched(app, rows, "wake-reuse-a", "Parser-wr", "Parser-wr");
  // A's job settles and is evicted by the switch.
  rows.running = [];
  bus.exited("Parser-wr", describeRecord(one.record).sessionId);
  await app.switchSession(`${app.sid}-wake-reuse`);
  await app.init(["Implement another gizmo"]);
  const two = await spawnAs(app, "Parser-wr", "wake-reuse-b");
  await app.emit("task:subagent:lifecycle", { id: "Parser-wr", status: "completed", sessionFile: two.sessionFile });
  await eventually(async () => describeRecord(two.record).ended, true);
  // B's record is revived by a wake, which registers a job under the freed id; no task call of any session returned it.
  bus.started("Parser-wr", describeRecord(two.record).sessionId);
  expect(records.inLifecycle("Parser-wr", describeRecord(two.record).sessionId)[0]).toBe(two.record);
  rows.recent.push({ id: "Parser-wr", agentId: "Parser-wr", type: "task", status: "completed", startTime: nextStart(), endTime: Date.now() + 60_000 });
  await app.event("tool_call", { toolName: "read", input: { path: "README.md" } });
  await eventually(async () => records.inLifecycle("Parser-wr").length, 0);
}, 30_000);

test("a mixed task call, one spawn failed inline, records the job ids of the jobs it started", async () => {
  const rows = jobBoard();
  const app = host({ snapshot: () => rows });
  await app.event("session_start");
  await app.init(["Implement gizmo"]);
  const one = await spawnAs(app, "Parser-mixed", "mixed-a");
  rows.running.push({ id: "Parser-mixed", agentId: "Parser-mixed", type: "task", status: "running", startTime: nextStart() });
  // A mixed call: one spawn failed inline (isError) beside the async job it started.
  await app.event("tool_result", { toolName: "task", toolCallId: "mixed-a", isError: true, input: {}, content: [], details: { async: { state: "running", jobId: "Parser-mixed", type: "task" }, progress: [{ id: "Parser-mixed" }] } });
  expect([...bus.jobOwners(rows.running[0])!]).toHaveLength(1);
  await app.switchSession(`${app.sid}-mixed`);
  settleJob(rows, "Parser-mixed", "Parser-mixed");
  await app.event("tool_call", { toolName: "read", input: { path: "README.md" } });
  await eventually(async () => describeRecord(one.record).ended, true);
}, 30_000);

test("a mixed task call whose job settled while its spawn ran does not end another session's revived record with the id", async () => {
  const rows = jobBoard();
  const app = host({ snapshot: () => rows });
  await app.event("session_start");
  await app.init(["Implement gizmo"]);
  const one = await spawnAs(app, "Parser-mset", "mset-a");
  await launched(app, rows, "mset-a", "Parser-mset", "Parser-mset");
  // A's job settles and is evicted by the switch; A's record left the lifecycle set without a settled exit.
  rows.running = [];
  bus.exited("Parser-mset", describeRecord(one.record).sessionId);
  await app.switchSession(`${app.sid}-mset`);
  await app.init(["Implement another gizmo"]);
  const two = await spawnAs(app, "Parser-mset", "mset-b");
  // A's record is revived; B's call registered a job under the freed id and it settled before the result arrived.
  await app.emit("task:subagent:lifecycle", { id: "Parser-mset", status: "completed", sessionFile: two.sessionFile });
  await eventually(async () => describeRecord(two.record).ended, true);
  bus.started("Parser-mset", describeRecord(one.record).sessionId);
  rows.recent.push({ id: "Parser-mset", agentId: "Parser-mset", type: "task", status: "completed", startTime: nextStart(), endTime: Date.now() + 60_000 });
  await app.event("tool_result", { toolName: "task", toolCallId: "mset-b", isError: true, input: {}, content: [], details: { async: { state: "running", jobId: "Parser-mset", type: "task" }, progress: [{ id: "Parser-mset" }] } });
  await new Promise(resolve => setTimeout(resolve, 200));
  expect(describeRecord(one.record).ended).toBe(false);
}, 30_000);

test("a task call that started several jobs records every id of jobIds", async () => {
  const rows = jobBoard();
  const app = host({ snapshot: () => rows });
  await app.event("session_start");
  await app.init(["Implement gizmo"]);
  await spawnAs(app, "Parser-multi", "multi-a");
  for (const id of ["Parser-multi", "Parser-multi-2", "Reviewer-multi"]) rows.running.push({ id, agentId: id, type: "task", status: "running", startTime: nextStart() });
  await app.event("tool_result", { toolName: "task", toolCallId: "multi-a", isError: false, input: {}, content: [], details: { async: { state: "running", jobId: "Parser-multi", jobIds: ["Parser-multi", "Parser-multi-2", "Reviewer-multi"], type: "task" }, progress: [{ id: "Parser-multi" }, { id: "Reviewer-multi" }] } });
  for (const row of rows.running) expect(bus.jobOwners(row)?.size).toBe(1);
  expect(bus.jobOwners({ id: "Parser-multi-3", startTime: nextStart() })).toBeUndefined();
}, 30_000);

test("two settled rows naming one old session's record end it once; the second row does not queue an exit", async () => {
  let recent: any[] = [];
  const app = host({ snapshot: () => ({ running: [], recent }) });
  await app.event("session_start");
  await app.init(["Implement gizmo"]);
  const one = await spawnAs(app, "Parser-rows", "rows-a");
  await app.switchSession(`${app.sid}-rows`);
  (one.record as any).isTeammate = true; (one.record as any).state = "assigned";
  const job = { id: "Parser-rows", agentId: "Parser-rows", type: "task", status: "completed" };
  recent = [{ ...job, endTime: Date.now() }, { ...job, id: "Parser-rows-2", endTime: Date.now() }];
  await app.event("tool_call", { toolName: "read", input: { path: "README.md" } });
  await eventually(async () => records.inLifecycle("Parser-rows").length === 0, true);
  await new Promise(resolve => setTimeout(resolve, 200));
  expect((one.record as any).queuedExit).toBeUndefined();
}, 30_000);

test("the job ends of several old sessions' subagents sharing an id end each record once, not again for the id's second job row", async () => {
  const app = host({ snapshot: () => ({ running: [], recent }) });
  let recent: any[] = [];
  await app.event("session_start");
  await app.init(["Implement gizmo"]);
  const one = await spawnAs(app, "Parser-twice", "twice-a");
  await app.switchSession(`${app.sid}-twice`);
  await app.init(["Implement another gizmo"]);
  const two = await spawnAs(app, "Parser-twice", "twice-b");
  await app.switchSession(`${app.sid}-twice-third`);
  // Teammates idle after a completed exit, and an exit applied to one already exited is queued behind it.
  for (const r of [one.record, two.record] as any[]) { r.isTeammate = true; r.state = "assigned"; }
  const job = { id: "Parser-twice", agentId: "Parser-twice", type: "task", status: "completed" };
  recent = [{ ...job, endTime: Date.now() }, { ...job, id: "Parser-twice-2", endTime: Date.now() }];
  await app.event("tool_call", { toolName: "read", input: { path: "README.md" } });
  await eventually(async () => records.inLifecycle("Parser-twice").length === 0, true);
  await new Promise(resolve => setTimeout(resolve, 200));
  expect((one.record as any).queuedExit).toBeUndefined();
  expect((two.record as any).queuedExit).toBeUndefined();
}, 30_000);

const startLess = (app: ReturnType<typeof host>, id: string) => app.emit("task:subagent:lifecycle", { id, status: "started", index: 0 });

test("a revived file-less subagent's exit does not end the other one still running with its id", async () => {
  const app = host();
  await app.event("session_start");
  await app.init(["Implement gizmo"]);
  await startLess(app, "Parser-revive");
  const one = records.inLifecycle("Parser-revive")[0]!;
  await app.switchSession(`${app.sid}-revive`);
  await app.init(["Implement another gizmo"]);
  await startLess(app, "Parser-revive");
  expect(records.inLifecycle("Parser-revive")).toHaveLength(2);
  const two = records.inLifecycle("Parser-revive").find(r => r !== one)!;
  await app.emit("task:subagent:lifecycle", { id: "Parser-revive", status: "completed" });
  // A follow-up or wake of one of them: its start has no file, so it is the record already in the set.
  await startLess(app, "Parser-revive");
  expect(records.inLifecycle("Parser-revive")).toHaveLength(2);
  await app.emit("task:subagent:lifecycle", { id: "Parser-revive", status: "completed" });
  await new Promise(resolve => setTimeout(resolve, 200));
  expect(describeRecord(one).ended).toBe(false);
  expect(describeRecord(two).ended).toBe(false);
  expect(records.inLifecycle("Parser-revive")).toHaveLength(2);
}, 30_000);

test("a held file-less exit is dropped when its record ends another way, so it does not end a third still running", async () => {
  const app = host();
  await app.event("session_start");
  await app.init(["Implement gizmo"]);
  const found: any[] = [];
  for (const n of [1, 2, 3]) {
    if (n > 1) { await app.switchSession(`${app.sid}-held${n}`); await app.init([`Implement gizmo ${n}`]); }
    await startLess(app, "Parser-held");
    found.push(records.inLifecycle("Parser-held").find(r => !found.includes(r))!);
  }
  await app.emit("task:subagent:lifecycle", { id: "Parser-held", status: "completed" });
  // The first record ends by another path (a job end): the held exit may have been its own.
  bus.exited("Parser-held", describeRecord(found[0]).sessionId);
  await app.emit("task:subagent:lifecycle", { id: "Parser-held", status: "completed" });
  await new Promise(resolve => setTimeout(resolve, 200));
  expect(describeRecord(found[1]).ended).toBe(false);
  expect(describeRecord(found[2]).ended).toBe(false);
  expect(records.inLifecycle("Parser-held")).toHaveLength(2);
}, 30_000);

test("an async job end that predates a record's latest lifecycle start does not exit the revived record", async () => {
  let recent: any[] = [];
  const app = host({ snapshot: () => ({ running: [], recent }) });
  await app.event("session_start");
  await app.init(["Implement gizmo"]);
  const beforeSpawn = Date.now();
  const { sessionFile, record } = await spawnAs(app, "Parser-revived", "revived-job");
  await app.emit("task:subagent:lifecycle", { id: "Parser-revived", status: "completed", sessionFile });
  await app.emit("task:subagent:lifecycle", { id: "Parser-revived", status: "started", sessionFile, index: 0 });
  const job = { id: "Parser-revived", agentId: "Parser-revived", type: "task", status: "completed" };
  recent = [{ ...job, startTime: Date.now() - 120_000, endTime: Date.now() - 60_000 }];
  await app.event("tool_call", { toolName: "read", input: { path: "README.md" } });
  expect(records.inLifecycle("Parser-revived")).toEqual([record]);
  // A stale run's end is set after the revival started, but its job was registered before the lifecycle exit, and before the record's first start.
  recent = [{ ...job, startTime: beforeSpawn, endTime: Date.now() + 60_000 }];
  await app.event("tool_call", { toolName: "read", input: { path: "README.md" } });
  expect(records.inLifecycle("Parser-revived")).toEqual([record]);
  // The revival's own job registers after its start.
  recent = [{ ...job, startTime: Date.now(), endTime: Date.now() + 60_000 }];
  await app.event("tool_call", { toolName: "read", input: { path: "README.md" } });
  expect(records.inLifecycle("Parser-revived")).toEqual([]);
}, 30_000);

test("a follow-up that lost the race to an IRC wake is ended by its job when its own exit is missed", async () => {
  let recent: any[] = [];
  const app = host({ snapshot: () => ({ running: [], recent }) });
  await app.event("session_start");
  await app.init(["Implement gizmo"]);
  const { sessionFile, record } = await spawnAs(app, "Parser-wake-race", "wake-race-a");
  await new Promise(resolve => setTimeout(resolve, 5));
  const registeredAt = Date.now();
  // The wake settles the id, then omp re-sends the follow-up's start; the follow-up's job was registered before the wake's exit.
  await app.emit("task:subagent:lifecycle", { id: "Parser-wake-race", status: "completed", sessionFile });
  await new Promise(resolve => setTimeout(resolve, 10));
  await app.emit("task:subagent:lifecycle", { id: "Parser-wake-race", status: "started", sessionFile, index: 0 });
  expect(records.inLifecycle("Parser-wake-race")).toEqual([record]);
  recent = [{ id: "Parser-wake-race", agentId: "Parser-wake-race", type: "task", status: "completed", startTime: registeredAt, endTime: Date.now() + 60_000 }];
  await app.event("tool_call", { toolName: "read", input: { path: "README.md" } });
  expect(records.inLifecycle("Parser-wake-race")).toEqual([]);
}, 30_000);

test("the wake's own job, ended before the follow-up's re-sent start, does not end the follow-up's run", async () => {
  let recent: any[] = [];
  const app = host({ snapshot: () => ({ running: [], recent }) });
  await app.event("session_start");
  await app.init(["Implement gizmo"]);
  const { sessionFile, record } = await spawnAs(app, "Parser-wake-own", "wake-own-a");
  await new Promise(resolve => setTimeout(resolve, 5));
  const registeredAt = Date.now();
  await app.emit("task:subagent:lifecycle", { id: "Parser-wake-own", status: "completed", sessionFile });
  const endTime = Date.now();
  await new Promise(resolve => setTimeout(resolve, 10));
  await app.emit("task:subagent:lifecycle", { id: "Parser-wake-own", status: "started", sessionFile, index: 0 });
  recent = [{ id: "Parser-wake-own", agentId: "Parser-wake-own", type: "task", status: "completed", startTime: registeredAt, endTime }];
  await app.event("tool_call", { toolName: "read", input: { path: "README.md" } });
  expect(records.inLifecycle("Parser-wake-own")).toEqual([record]);
}, 30_000);

test("a job omp cancelled at the lead's switch, with no end time yet, leaves the old session's record in the lifecycle set", async () => {
  let recent: any[] = [];
  const app = host({ snapshot: () => ({ running: [], recent }) });
  await app.event("session_start");
  await app.init(["Implement gizmo"]);
  const { record } = await spawnAs(app, "Parser-cancelled-switch", "cancelled-switch");
  await app.switchSession(`${app.sid}-cancelled-switch`);
  recent = [{ id: "Parser-cancelled-switch", agentId: "Parser-cancelled-switch", type: "task", status: "cancelled", startTime: Date.now() - 1000 }];
  await app.event("tool_call", { toolName: "read", input: { path: "README.md" } });
  expect(records.inLifecycle("Parser-cancelled-switch")).toEqual([record]);
  await app.emit("task:subagent:event", { id: "Parser-cancelled-switch", event: text("Parsed before the cancel landed.") });
  await eventually(async () => (record as any).report, "Parsed before the cancel landed.");
}, 30_000);

test("a cancelled job with an end time does not end an old session's record in the lifecycle set; its lifecycle exit does", async () => {
  let recent: any[] = [];
  const app = host({ snapshot: () => ({ running: [], recent }) });
  await app.event("session_start");
  await app.init(["Implement gizmo"]);
  const { sessionFile, record } = await spawnAs(app, "Parser-cancel-ended", "cancel-ended");
  await app.switchSession(`${app.sid}-cancel-ended`);
  await app.emit("task:subagent:lifecycle", { id: "Parser-cancel-ended", status: "started", sessionFile, index: 0 });
  recent = [{ id: "Parser-cancel-ended", agentId: "Parser-cancel-ended", type: "task", status: "cancelled", startTime: Date.now(), endTime: Date.now() }];
  await app.event("tool_call", { toolName: "read", input: { path: "README.md" } });
  expect(records.inLifecycle("Parser-cancel-ended")).toEqual([record]);
  await app.emit("task:subagent:lifecycle", { id: "Parser-cancel-ended", status: "cancelled", sessionFile });
  await eventually(async () => records.inLifecycle("Parser-cancel-ended").length, 0);
}, 30_000);

test("a revival whose first run's exit was missed stays in the lifecycle set when only an older run's job is in recent", async () => {
  let recent: any[] = [];
  const app = host({ snapshot: () => ({ running: [], recent }) });
  await app.event("session_start");
  await app.init(["Implement gizmo"]);
  const { sessionFile, record } = await spawnAs(app, "Parser-missed-exit", "missed-exit");
  await new Promise(resolve => setTimeout(resolve, 5));
  await app.emit("task:subagent:lifecycle", { id: "Parser-missed-exit", status: "started", sessionFile, index: 0 });
  expect(records.exitedAt("Parser-missed-exit", describeRecord(record).sessionId)).toBeUndefined();
  recent = [{ id: "Parser-missed-exit", agentId: "Parser-missed-exit", type: "task", status: "completed", startTime: Date.now() - 120_000, endTime: Date.now() - 60_000 }];
  await app.event("tool_call", { toolName: "read", input: { path: "README.md" } });
  expect(records.inLifecycle("Parser-missed-exit")).toEqual([record]);
}, 30_000);

test("after the exit stamp is dropped with its record and the session resumed, an older run's job still does not exit the revival", async () => {
  let recent: any[] = [];
  const app = host({ snapshot: () => ({ running: [], recent }) });
  await app.event("session_start");
  await app.init(["Implement gizmo"]);
  const { sessionFile, record } = await spawnAs(app, "Parser-dropped-stamp", "dropped-stamp");
  const key = describeRecord(record).sessionId;
  await app.emit("task:subagent:lifecycle", { id: "Parser-dropped-stamp", status: "completed", sessionFile });
  expect(records.exitedAt("Parser-dropped-stamp", key)).toBeDefined();
  bus.releaseLead(describeRecord(record).leadSessionId);
  expect(records.at(key)).toBeUndefined();
  expect(records.exitedAt("Parser-dropped-stamp", key)).toBeUndefined();
  await new Promise(resolve => setTimeout(resolve, 5));
  await app.emit("task:subagent:lifecycle", { id: "Parser-dropped-stamp", status: "started", sessionFile, index: 0 });
  const revived = records.at(key)!;
  expect(records.inLifecycle("Parser-dropped-stamp")).toEqual([revived]);
  recent = [{ id: "Parser-dropped-stamp", agentId: "Parser-dropped-stamp", type: "task", status: "completed", startTime: Date.now() - 120_000, endTime: Date.now() - 60_000 }];
  await app.event("tool_call", { toolName: "read", input: { path: "README.md" } });
  expect(records.inLifecycle("Parser-dropped-stamp")).toEqual([revived]);
}, 30_000);

test("an exit without a record under its key stamps nothing", async () => {
  const app = host();
  await app.event("session_start");
  bus.exited("Nobody-stamped", "no-such-key");
  expect(records.exitedAt("Nobody-stamped", "no-such-key")).toBeUndefined();
});

test("a job no longer running ends the live lead's record by its status, cancelled or without an end time included; an old session's record needs an end time and not cancelled", async () => {
  let recent: any[] = [];
  const app = host({ snapshot: () => ({ running: [], recent }) });
  await app.event("session_start");
  await app.init(["Implement gizmo"]);
  const job = (id: string, extra: object = {}) => ({ id, agentId: id, type: "task", status: "cancelled", startTime: Date.now(), ...extra });
  // The live lead's record in the lifecycle set: a cancelled job without an end time ends it.
  const live = await spawnAs(app, "Parser-cancel-live", "cancel-live");
  recent = [job("Parser-cancel-live")];
  await app.event("tool_call", { toolName: "read", input: { path: "README.md" } });
  await eventually(async () => records.inLifecycle("Parser-cancel-live").length, 0);
  expect(live.record).toBeDefined();
  // A record the lead's own fallback finds (no lifecycle start): the same rule.
  const restored = await spawnAs(app, "Parser-cancel-restored", "cancel-restored");
  bus.exited("Parser-cancel-restored", describeRecord(restored.record).sessionId);
  recent = [job("Parser-cancel-restored")];
  await app.event("tool_call", { toolName: "read", input: { path: "README.md" } });
  await eventually(async () => describeRecord(restored.record).ended, true);
  // An old session's record: no end time, or a cancelled job, ends nothing.
  const old = await spawnAs(app, "Parser-cancel-old", "cancel-old");
  await app.switchSession(`${app.sid}-cancel-old`);
  recent = [job("Parser-cancel-old")];
  await app.event("tool_call", { toolName: "read", input: { path: "README.md" } });
  recent = [job("Parser-cancel-old", { endTime: Date.now() })];
  await app.event("tool_call", { toolName: "read", input: { path: "README.md" } });
  expect(records.inLifecycle("Parser-cancel-old")).toEqual([old.record]);
  recent = [job("Parser-cancel-old", { status: "completed", endTime: Date.now() })];
  await app.event("tool_call", { toolName: "read", input: { path: "README.md" } });
  await eventually(async () => records.inLifecycle("Parser-cancel-old").length, 0);
}, 30_000);

test("a job started before the resume and cancelled by the switch never ends its still-running record, though the plugin first lists it after the resume and it settles later; the record's own completed job does", async () => {
  let recent: any[] = [];
  const app = host({ snapshot: () => ({ running: [], recent }) });
  await app.event("session_start");
  await app.init(["Implement gizmo"]);
  const first = app.sid!, sleep = () => new Promise(resolve => setTimeout(resolve, 5));
  const one = await spawnAs(app, "Parser-cancel-resume", "cancel-resume");
  const startTime = Date.now();
  await sleep();
  await app.switchSession(`${first}-cancel-resume`);
  await sleep();
  await app.switchSession(first, { resume: true });
  recent = [{ id: "Parser-cancel-resume", agentId: "Parser-cancel-resume", type: "task", status: "cancelled", startTime }];
  await app.event("tool_call", { toolName: "read", input: { path: "README.md" } });
  expect(records.inLifecycle("Parser-cancel-resume")).toEqual([one.record]);
  recent = [{ ...recent[0], endTime: Date.now() }];
  await app.event("tool_call", { toolName: "read", input: { path: "README.md" } });
  expect(records.inLifecycle("Parser-cancel-resume")).toEqual([one.record]);
  expect(describeRecord(one.record).ended).toBeFalsy();
  recent = [{ id: "Parser-cancel-resume", agentId: "Parser-cancel-resume", type: "task", status: "completed", startTime, endTime: Date.now() }];
  await app.event("tool_call", { toolName: "read", input: { path: "README.md" } });
  await eventually(async () => records.inLifecycle("Parser-cancel-resume").length, 0);
}, 30_000);

test("a job registered while a resume waits for the leaving session's audit, then cancelled once the session is live, ends its record as aborted", shortened(LIMITS, "shutdownMs", 200, async () => {
  let recent: any[] = [], stalled = false;
  const hold = holdKata(() => stalled);
  const app = host({ snapshot: () => ({ running: [], recent }), before: hold.before });
  await app.event("session_start");
  await app.init(["Implement gizmo"]);
  const first = app.sid!, sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
  const one = await spawnAs(app, "Parser-audit-wait", "audit-wait");
  await app.switchSession(`${first}-audit-wait`);
  await app.init(["Implement widget"]);
  await app.settled();
  stalled = true;
  const back = app.switchSession(first, { resume: true });
  await sleep(600);
  const startTime = Date.now();
  await sleep(20);
  stalled = false; hold.release();
  await back;
  recent = [{ id: "Parser-audit-wait", agentId: "Parser-audit-wait", type: "task", status: "cancelled", startTime }];
  await app.event("tool_call", { toolName: "read", input: { path: "README.md" } });
  await eventually(async () => records.inLifecycle("Parser-audit-wait").length, 0);
  expect(one.record).toBeDefined();
}), 30_000);

test("a job started after the resume and cancelled ends its record as aborted", async () => {
  let recent: any[] = [];
  const app = host({ snapshot: () => ({ running: [], recent }) });
  await app.event("session_start");
  await app.init(["Implement gizmo"]);
  const first = app.sid!, sleep = () => new Promise(resolve => setTimeout(resolve, 5));
  await app.switchSession(`${first}-cancel-after`);
  await sleep();
  await app.switchSession(first, { resume: true });
  await sleep();
  const one = await spawnAs(app, "Parser-cancel-after", "cancel-after");
  recent = [{ id: "Parser-cancel-after", agentId: "Parser-cancel-after", type: "task", status: "cancelled", startTime: Date.now() }];
  await app.event("tool_call", { toolName: "read", input: { path: "README.md" } });
  await eventually(async () => records.inLifecycle("Parser-cancel-after").length, 0);
  expect(one.record).toBeDefined();
}, 30_000);

const attempts: [string, object][] = [
  ["a /new", { type: "session_before_switch", reason: "new" }],
  ["a resume of another session file", { type: "session_before_switch", reason: "resume", targetSessionFile: "/tmp/kata-other-session.jsonl" }],
  ["an entry fork", { type: "session_before_branch", reason: "fork", entryId: "e1" }],
  ["an entry branch", { type: "session_before_branch", reason: "branch", entryId: "e1" }],
  ["a /btw", { type: "session_before_branch", reason: "btw", entryId: "e1" }],
];
for (const [label, attempt] of attempts) {
  test(`${label} that fails after omp cancelled the jobs does not end a record by a job that started before the attempt; a job started after it still does`, async () => {
    let recent: any[] = [];
    const app = host({ snapshot: () => ({ running: [], recent }) });
    await app.event("session_start");
    await app.init(["Implement gizmo"]);
    const sleep = () => new Promise(resolve => setTimeout(resolve, 5));
    const before = await spawnAs(app, "Parser-failed-switch", "failed-switch");
    const startedBefore = Date.now();
    await sleep();
    await app.event((attempt as any).type, attempt);
    await sleep();
    await app.event("before_agent_start", { type: "before_agent_start", prompt: "go", systemPrompt: "" });
    recent = [{ id: "Parser-failed-switch", agentId: "Parser-failed-switch", type: "task", status: "cancelled", startTime: startedBefore }];
    await app.event("tool_call", { toolName: "read", input: { path: "README.md" } });
    expect(records.inLifecycle("Parser-failed-switch")).toEqual([before.record]);
    recent = [{ ...recent[0], startTime: Date.now() }];
    await app.event("tool_call", { toolName: "read", input: { path: "README.md" } });
    await eventually(async () => records.inLifecycle("Parser-failed-switch").length, 0);
  }, 30_000);
}

for (const [label, attempt] of attempts) {
  test(`the lifecycle exit of a delegate still ends it after ${label} that failed`, async () => {
    const app = host();
    await app.event("session_start");
    await app.init(["Implement gizmo"]);
    const one = await spawnAs(app, "Parser-exit-after-failed", "exit-after-failed");
    await app.event((attempt as any).type, attempt);
    await app.event("before_agent_start", { type: "before_agent_start", prompt: "go", systemPrompt: "" });
    await app.emit("task:subagent:lifecycle", { id: "Parser-exit-after-failed", status: "completed", sessionFile: one.sessionFile });
    await eventually(async () => describeRecord(one.record).ended, true);
    expect(records.inLifecycle("Parser-exit-after-failed")).toEqual([]);
  }, 30_000);
}

test("a resume of the session's own file stamps nothing: a job cancelled after the session was live still ends its record", async () => {
  let recent: any[] = [];
  const app = host({ snapshot: () => ({ running: [], recent }) });
  await app.event("session_start");
  await app.init(["Implement gizmo"]);
  const one = await spawnAs(app, "Parser-same-file", "same-file");
  const startTime = Date.now();
  await tick();
  await app.switchSession(app.sid!, { resume: true });
  await tick();
  recent = [{ id: "Parser-same-file", agentId: "Parser-same-file", type: "task", status: "cancelled", startTime }];
  await app.event("tool_call", { toolName: "read", input: { path: "README.md" } });
  await eventually(async () => describeRecord(one.record).ended, true);
}, 30_000);

test("a second /new after a vetoed one ends the leaving session's delegate by its completed job row", async () => {
  let recent: any[] = [];
  const app = host({ snapshot: () => ({ running: [], recent }) });
  await app.event("session_start");
  await app.init(["Implement gizmo"]);
  const one = await spawnAs(app, "Parser-vetoed-twice", "vetoed-twice");
  await app.event("session_before_switch", { type: "session_before_switch", reason: "new" });
  recent = [{ id: "Parser-vetoed-twice", agentId: "Parser-vetoed-twice", type: "task", status: "completed", endTime: Date.now() }];
  await app.event("session_before_switch", { type: "session_before_switch", reason: "new" });
  await eventually(async () => describeRecord(one.record).ended, true);
}, 30_000);

test("quitting after a vetoed /new ends the leaving session's delegate by its completed job row", async () => {
  let recent: any[] = [];
  const app = host({ snapshot: () => ({ running: [], recent }) });
  await app.event("session_start");
  await app.init(["Implement gizmo"]);
  const one = await spawnAs(app, "Parser-vetoed-quit", "vetoed-quit");
  await app.event("session_before_switch", { type: "session_before_switch", reason: "new" });
  recent = [{ id: "Parser-vetoed-quit", agentId: "Parser-vetoed-quit", type: "task", status: "completed", endTime: Date.now() }];
  await app.event("session_shutdown");
  await eventually(async () => describeRecord(one.record).ended, true);
}, 30_000);

test("after a plain fork, the old session's delegate that missed its exit is ended by its completed job row", async () => {
  let recent: any[] = [];
  const app = host({ snapshot: () => ({ running: [], recent }) });
  await app.event("session_start");
  await app.init(["Implement gizmo"]);
  const one = await spawnAs(app, "Parser-forked-old", "forked-old");
  await app.switchSession(`${app.sid}-forked-old`, { fork: true });
  recent = [{ id: "Parser-forked-old", agentId: "Parser-forked-old", type: "task", status: "completed", endTime: Date.now() }];
  await app.event("tool_call", { toolName: "read", input: { path: "README.md" } });
  await eventually(async () => describeRecord(one.record).ended, true);
}, 30_000);

test("after a plain fork, a completed job row of the fork's own delegate ends the fork's record and leaves the old session's record with the same id", async () => {
  const rows = jobBoard();
  const app = host({ snapshot: () => rows });
  await app.event("session_start");
  await app.init(["Implement gizmo"]);
  const one = await spawnAs(app, "Parser-forked-twin", "forked-twin-a");
  await launched(app, rows, "forked-twin-a", "Parser-forked-twin", "Parser-forked-twin");
  await app.switchSession(`${app.sid}-forked-twin`, { fork: true });
  const two = await spawnAs(app, "Parser-forked-twin", "forked-twin-b");
  await launched(app, rows, "forked-twin-b", "Parser-forked-twin-2", "Parser-forked-twin");
  settleJob(rows, "Parser-forked-twin-2", "Parser-forked-twin");
  await app.event("tool_call", { toolName: "read", input: { path: "README.md" } });
  await eventually(async () => describeRecord(two.record).ended, true);
  expect(describeRecord(one.record).ended).toBe(false);
  expect(records.inLifecycle("Parser-forked-twin")).toEqual([one.record]);
}, 30_000);

test("a subagent instance ends the live lead's record by a cancelled job without an end time, as the lead's own instance does", async () => {
  let recent: any[] = [];
  const app = host();
  await app.event("session_start");
  await app.init(["Implement gizmo"]);
  const { sessionFile, record } = await spawnAs(app, "Parser-sub-instance", "sub-instance");
  const sub = host({ sessionFile, agent: { kind: "sub", id: "Parser-sub-instance", parentId: app.ctx.agent.id }, snapshot: () => ({ running: [], recent }) });
  recent = [{ id: "Parser-sub-instance", agentId: "Parser-sub-instance", type: "task", status: "cancelled", startTime: Date.now() }];
  await sub.event("tool_call", { toolName: "read", input: { path: "README.md" } });
  await eventually(async () => records.inLifecycle("Parser-sub-instance").length, 0);
  expect(record).toBeDefined();
}, 30_000);

test("a subagent instance does not end the leaving session's record by the job omp cancelled at the switch while the lead's audit is awaited; a switch that does not happen publishes the session again", async () => {
  let recent: any[] = [];
  const app = host();
  await app.event("session_start");
  await app.init(["Implement gizmo"]);
  const { sessionFile, record } = await spawnAs(app, "Parser-switch-window", "switch-window");
  const sub = host({ sessionFile, agent: { kind: "sub", id: "Parser-switch-window", parentId: app.ctx.agent.id }, snapshot: () => ({ running: [], recent }) });
  await app.event("session_before_switch", { type: "session_before_switch", reason: "new" });
  recent = [{ id: "Parser-switch-window", agentId: "Parser-switch-window", type: "task", status: "cancelled", startTime: Date.now() }];
  await sub.event("tool_call", { toolName: "read", input: { path: "README.md" } });
  expect(records.inLifecycle("Parser-switch-window")).toEqual([record]);
  await app.event("before_agent_start", { type: "before_agent_start", prompt: "go", systemPrompt: "" });
  await sub.event("tool_call", { toolName: "read", input: { path: "README.md" } });
  await eventually(async () => records.inLifecycle("Parser-switch-window").length, 0);
}, 30_000);

const tick = () => new Promise(resolve => setTimeout(resolve, 4));
const bareRecord: any = { id: "J", sessionId: "k", leadSessionId: "lead" };

test("a session's live-since time survives a prune while it is the last one published or leads a record, and goes once another session is live; resetBus forgets it", async () => {
  const job = { id: "J", startTime: Date.now(), status: "cancelled" };
  bus.resetBus();
  await tick();
  bus.publishLive("lead");
  expect(bus.ends(job, bareRecord, "lead")).toBe(false);
  // A cancelled switch leaves it unpublished; republishing it does not move its time.
  bus.publishLive(undefined);
  bus.pruneLive();
  bus.publishLive("lead");
  expect(bus.ends(job, bareRecord, "lead")).toBe(false);
  bus.publishLive("other");
  bus.publishLive(undefined);
  bus.pruneLive();
  expect(bus.ends(job, bareRecord, "lead")).toBe(true);
  bus.resetBus();
  expect(bus.ends(job, bareRecord, "lead")).toBe(true);
});

test("a settled job that is not cancelled ends a record of another lead session too; a cancelled one ends only the live lead's", () => {
  const job = { id: "J", startTime: Date.now() - 10, endTime: Date.now(), status: "completed" };
  expect(bus.ends(job, bareRecord, "lead")).toBe(true);
  expect(bus.ends(job, bareRecord, "other")).toBe(true);
  expect(bus.ends({ ...job, status: "failed" }, bareRecord, undefined)).toBe(true);
  expect(bus.ends({ ...job, status: "completed", endTime: undefined }, bareRecord, "other")).toBe(false);
  expect(bus.ends({ ...job, status: "cancelled" }, bareRecord, "other")).toBe(false);
  expect(bus.ends({ ...job, status: "cancelled" }, bareRecord, "lead")).toBe(true);
});

test("quitting during a /new that has not finished does not end the leaving session's delegates by the jobs omp cancelled at the switch", async () => {
  let recent: any[] = [];
  const app = host({ snapshot: () => ({ running: [], recent }) });
  await app.event("session_start");
  await app.init(["Implement gizmo"]);
  const one = await spawnAs(app, "Parser-quit-during-new", "quit-during-new");
  const startTime = Date.now();
  await tick();
  await app.event("session_before_switch", { type: "session_before_switch", reason: "new" });
  recent = [{ id: "Parser-quit-during-new", agentId: "Parser-quit-during-new", type: "task", status: "cancelled", startTime }];
  await app.event("session_shutdown");
  expect(records.inLifecycle("Parser-quit-during-new")).toEqual([one.record]);
  expect(describeRecord(one.record).ended).toBeFalsy();
}, 30_000);

test("a first start under a new key keeps the held file-less exits, so the exits of all three records settle them", async () => {
  const app = host();
  await app.event("session_start");
  await app.init(["Implement gizmo"]);
  const found: any[] = [];
  const next = async (n: number) => {
    if (n > 1) { await app.switchSession(`${app.sid}-newkey${n}`); await app.init([`Implement gizmo ${n}`]); }
    await startLess(app, "Parser-newkey");
    found.push(records.inLifecycle("Parser-newkey").find(r => !found.includes(r))!);
  };
  await next(1);
  await next(2);
  await app.emit("task:subagent:lifecycle", { id: "Parser-newkey", status: "completed" });
  await next(3);
  await app.emit("task:subagent:lifecycle", { id: "Parser-newkey", status: "completed" });
  await app.emit("task:subagent:lifecycle", { id: "Parser-newkey", status: "completed" });
  await eventually(async () => found.every(r => describeRecord(r).ended), true);
  expect(records.inLifecycle("Parser-newkey")).toEqual([]);
}, 30_000);

test("a lead event while a switch is under way does not publish the leaving session; a cancelled switch's next turn does", async () => {
  const app = host();
  await app.event("session_start");
  await app.init(["Implement gizmo"]);
  const first = app.sid!;
  expect(bus.liveLead()).toBe(first);
  await app.switchSession(`${first}-switching`, { afterLeave: async () => {
    await app.event("tool_call", { toolName: "read", input: { path: "README.md" } });
    expect(bus.liveLead()).toBeUndefined();
  } });
  expect(bus.liveLead()).toBe(app.sid);
  const second = app.sid!;
  await app.event("session_before_switch", { type: "session_before_switch", reason: "new" });
  await app.event("tool_call", { toolName: "read", input: { path: "README.md" } });
  expect(bus.liveLead()).toBeUndefined();
  await app.event("before_agent_start", { type: "before_agent_start", prompt: "go", systemPrompt: "" });
  expect(bus.liveLead()).toBe(second);
}, 30_000);

test("a job omp cancelled at the lead's switch does not end a record outside the lifecycle set when the lead resumes that session", async () => {
  let recent: any[] = [];
  const app = host({ snapshot: () => ({ running: [], recent }) });
  await app.event("session_start");
  await app.init(["Implement gizmo"]);
  const first = app.sid!, sleep = () => new Promise(resolve => setTimeout(resolve, 5));
  const one = await spawnAs(app, "Parser-cancel-outside", "cancel-outside");
  bus.exited("Parser-cancel-outside", describeRecord(one.record).sessionId);
  await app.switchSession(`${first}-cancel-outside`, { afterLeave: () => { recent = [{ id: "Parser-cancel-outside", agentId: "Parser-cancel-outside", type: "task", status: "cancelled", startTime: Date.now() - 1000 }]; } });
  await sleep();
  await app.switchSession(first, { resume: true });
  await app.event("tool_call", { toolName: "read", input: { path: "README.md" } });
  expect(describeRecord(one.record).ended).toBeFalsy();
}, 30_000);

test("a revival's own job, registered after the exit, ends it even when its end time is the run's", async () => {
  let recent: any[] = [];
  const app = host({ snapshot: () => ({ running: [], recent }) });
  await app.event("session_start");
  await app.init(["Implement gizmo"]);
  const { sessionFile, record } = await spawnAs(app, "Parser-own-job", "own-job");
  await app.emit("task:subagent:lifecycle", { id: "Parser-own-job", status: "completed", sessionFile });
  await new Promise(resolve => setTimeout(resolve, 5));
  await app.emit("task:subagent:lifecycle", { id: "Parser-own-job", status: "started", sessionFile, index: 0 });
  await new Promise(resolve => setTimeout(resolve, 5));
  recent = [{ id: "Parser-own-job", agentId: "Parser-own-job", type: "task", status: "completed", startTime: Date.now(), endTime: Date.now() }];
  await app.event("tool_call", { toolName: "read", input: { path: "README.md" } });
  expect(records.inLifecycle("Parser-own-job")).toEqual([]);
  expect(record).toBeDefined();
}, 30_000);

const closeChild = (ticket: string) => childRef(`v2test#${ticket}`, "Add the ignore file").then(ref => closeRef(ref, "child done"));

test("a plan-parent ticket whose item was done is marked completed when its last plain child closes in a fork", async () => {
  const { app, ticket, item } = await claimedParent();
  await app.call({ op: "init", items: [item, "Add the ignore file"] });
  expect((await app.call({ op: "done", task: item })).isError).toBeUndefined();
  await app.switchSession(`${app.sid}-fork`, { listFirst: true, fork: true });
  await closeChild(ticket);
  const last = await app.call({ op: "done", task: "Add the ignore file" });
  expect(last.isError, resultText(last)).toBeUndefined();
  expect(await todoStatusOf(ticket)).toBe("completed");
});

test("the mark of a plan-parent ticket that conflicts with another write is read again once and lands", async () => {
  let conflicts = 0, armed = false, claimed = "";
  const app = host({ before: (args: string[]) => armed && claimed !== "" && metaWrite(args, "todo.status", claimed)?.includes("completed") && conflicts++ === 0 ? revisionConflict() : undefined });
  await app.event("session_start");
  const ticket = await issue("Claimed ticket"); await kata(["claim", ticket, "--json"]);
  claimed = ticket;
  await app.event("tool_result", { toolName: "bash", input: { command: `kata claim v2test#${ticket}` }, isError: false, details: { exitCode: 0 } });
  const item = `v2test#${ticket}: write the greeting`;
  await app.call({ op: "init", items: [item, "Add the ignore file"] });
  expect((await app.call({ op: "done", task: item })).isError).toBeUndefined();
  await closeChild(ticket);
  armed = true;
  expect((await app.call({ op: "done", task: "Add the ignore file" })).isError).toBeUndefined();
  expect(conflicts).toBe(2);
  expect(await todoStatusOf(ticket)).toBe("completed");
});

test("a delegate whose plan parent is its assigned ticket still closes it first: plain tasks under it do not make its item an earlier one", async () => {
  const app = await begin();
  const a = await issue("Ticket A");
  await app.call({ op: "init", items: [`v2test#${a}: write the widget parser`] });
  await app.event("tool_call", { toolName: "task", toolCallId: "parent-ticket", input: { name: "Parser", task: `Work v2test#${a} and report back.` } });
  const sessionFile = `${scratch}/parent-ticket.jsonl`;
  await app.emit("task:subagent:lifecycle", { id: "parent-ticket", status: "started", sessionFile, parentToolCallId: "parent-ticket", index: 0 });
  const worker = host({ sessionFile, agent: { kind: "sub", id: "parent-ticket", parentId: app.ctx.agent.id } });
  await worker.event("session_start");
  const own = `v2test#${a}: parse the widgets`;
  expect((await worker.call({ op: "init", items: [own, "Plain step"] })).isError).toBeUndefined();
  const refused = await worker.call({ op: "done", task: own });
  expect(refused.isError).toBe(true);
  expect(resultText(refused)).toContain("Close the ticket first");
});

test("a todo.status somebody else set completed on a ticket whose item is in progress is left as it is", async () => {
  const app = await begin();
  const a = await issue("Ticket A");
  await app.call({ op: "init", items: [`v2test#${a}: write the script`, "Plain item"] });
  await kata(["meta", "set", a, "todo.status", "completed", "--json"]);
  expect((await app.call({ op: "append", items: ["More"] })).isError).toBeUndefined();
  expect(await todoStatusOf(a)).toBe("completed");
});

test("a finished plan parent is not marked completed again after a restart over a status somebody set later", async () => {
  const { app, ticket, item } = await claimedParent();
  await app.call({ op: "init", items: [item, "Add the ignore file"] });
  expect((await app.call({ op: "done", task: item })).isError).toBeUndefined();
  await closeChild(ticket);
  expect((await app.call({ op: "done", task: "Add the ignore file" })).isError).toBeUndefined();
  expect(await todoStatusOf(ticket)).toBe("completed");
  await kata(["meta", "set", ticket, "todo.status", "in_progress", "--json"]);
  const resumed = host({ sid: app.sid, entries: structuredClone(app.entries) });
  await resumed.event("session_start");
  await resumed.edit(app.list());
  expect((await resumed.call({ op: "append", items: ["Another plain task"] })).isError).toBeUndefined();
  await resumed.edit(resumed.list());
  expect(await todoStatusOf(ticket)).toBe("in_progress");
});

test("a failed mark that is no conflict is not tried again", async () => {
  let writes = 0, armed = false, held = "";
  const app = host({ before: (args: string[]) => armed && metaWrite(args, "todo.status", held)?.includes("completed") && ++writes ? { code: 1, stdout: "", stderr: "permission denied" } : undefined });
  await app.event("session_start");
  const ticket = await issue("Claimed ticket"); await kata(["claim", ticket, "--json"]);
  held = ticket;
  await app.event("tool_result", { toolName: "bash", input: { command: `kata claim v2test#${ticket}` }, isError: false, details: { exitCode: 0 } });
  const item = `v2test#${ticket}: write the greeting`;
  await app.call({ op: "init", items: [item, "Add the ignore file"] });
  expect((await app.call({ op: "done", task: item })).isError).toBeUndefined();
  await closeChild(ticket);
  armed = true;
  await app.call({ op: "done", task: "Add the ignore file" });
  expect(writes).toBe(1);
  expect(await todoStatusOf(ticket)).not.toBe("completed");
});

test("a delegate's pass never marks the ticket it was assigned completed", async () => {
  const app = await begin();
  const a = await issue("Ticket A");
  await app.call({ op: "init", items: [`v2test#${a}: write the widget parser`] });
  await app.event("tool_call", { toolName: "task", toolCallId: "assigned-mark", input: { name: "Parser", task: `Work v2test#${a} and report back.` } });
  const sessionFile = `${scratch}/assigned-mark.jsonl`;
  await app.emit("task:subagent:lifecycle", { id: "assigned-mark", status: "started", sessionFile, parentToolCallId: "assigned-mark", index: 0 });
  const worker = host({ sessionFile, agent: { kind: "sub", id: "assigned-mark", parentId: app.ctx.agent.id } });
  await worker.event("session_start");
  const own = `v2test#${a}: parse the widgets`;
  expect((await worker.call({ op: "init", items: [own, "Add the ignore file"] })).isError).toBeUndefined();
  const phases = worker.list();
  phases[0].tasks[0].status = "completed";
  await worker.edit(phases);
  await closeChild(a);
  phases[0].tasks[1].status = "completed";
  await worker.edit(phases);
  expect(await todoStatusOf(a)).not.toBe("completed");
  expect((await show(a)).issue.status).toBe("open");
});

test("a plain child that opens again after the plan-parent ticket was marked completed sets it back to pending", async () => {
  const { app, ticket, item } = await claimedParent();
  await app.call({ op: "init", items: [item, "Add the ignore file"] });
  expect((await app.call({ op: "done", task: item })).isError).toBeUndefined();
  await closeChild(ticket);
  expect((await app.call({ op: "done", task: "Add the ignore file" })).isError).toBeUndefined();
  expect(await todoStatusOf(ticket)).toBe("completed");
  const more = await app.call({ op: "append", items: ["Another plain task"] });
  expect(more.isError, resultText(more)).toBeUndefined();
  expect(await todoStatusOf(ticket)).toBe("pending");
});

test("a plain child completed through /todo and closed by kata close later marks the plan-parent ticket once the close is seen", async () => {
  const { app, ticket, item } = await claimedParent();
  await app.call({ op: "init", items: [item, "Add the ignore file"] });
  expect((await app.call({ op: "done", task: item })).isError).toBeUndefined();
  const phases = app.list();
  phases[0].tasks[1].status = "completed";
  await app.edit(phases);
  expect(await todoStatusOf(ticket)).not.toBe("completed");
  await closeChild(ticket);
  const renamed = app.list();
  renamed[0].name = "Renamed phase";
  await app.edit(renamed);
  expect(await todoStatusOf(ticket)).toBe("completed");
});

test("a dropped item of the plan-parent ticket does not keep the ticket from being marked completed", async () => {
  const { app, ticket, item } = await claimedParent();
  const dropped = `v2test#${ticket}: second step`;
  await app.call({ op: "init", items: [item, dropped, "Add the ignore file"] });
  expect((await app.call({ op: "drop", task: dropped })).isError).toBeUndefined();
  expect((await app.call({ op: "done", task: item })).isError).toBeUndefined();
  await closeChild(ticket);
  expect((await app.call({ op: "done", task: "Add the ignore file" })).isError).toBeUndefined();
  expect(await todoStatusOf(ticket)).toBe("completed");
});

test("a conflict on the ticket's todo.status that another writer changed meanwhile is not written over", async () => {
  let armed = false, writes = 0, claimed = "";
  const app = host({ before: async (args: string[]) => {
    if (!armed || !metaWrite(args, "todo.status", claimed)?.includes("completed")) return undefined;
    if (writes++ === 0) await kata(["meta", "set", claimed, "todo.status", "in_progress", "--json"]);
    return revisionConflict();
  } });
  await app.event("session_start");
  const ticket = await issue("Claimed ticket"); await kata(["claim", ticket, "--json"]);
  claimed = ticket;
  await app.event("tool_result", { toolName: "bash", input: { command: `kata claim v2test#${ticket}` }, isError: false, details: { exitCode: 0 } });
  const item = `v2test#${ticket}: write the greeting`;
  await app.call({ op: "init", items: [item, "Add the ignore file"] });
  expect((await app.call({ op: "done", task: item })).isError).toBeUndefined();
  await closeChild(ticket);
  armed = true;
  await app.call({ op: "done", task: "Add the ignore file" });
  expect(writes).toBe(1);
  expect(await todoStatusOf(ticket)).toBe("in_progress");
});

const delegateTicket = async (app: Awaited<ReturnType<typeof begin>>, a: string, id: string) => {
  await app.event("tool_call", { toolName: "task", toolCallId: id, input: { name: "Worker", task: `Work v2test#${a}: make the change.` } });
  await app.emit("task:subagent:lifecycle", { id, status: "started", sessionFile: `${scratch}/${id}.jsonl`, parentToolCallId: id, index: 0 });
};

test("an item naming a ticket this session's delegate already holds joins the plan as a delegated item", async () => {
  const app = await begin();
  const a = await issue("Ticket A");
  await delegateTicket(app, a, "held-first");
  await eventually(async () => (await show(a)).issue.metadata?.["todo.status"], "in_progress");
  const before = await show(a);
  const item = `v2test#${a}: make the change`;
  const result = await app.call({ op: "init", list: [{ phase: "P", items: [item, "Plain step"] }] });
  expect(result.isError, resultText(result)).toBeUndefined();
  expect(notified(app, /delegate/i)).toBe(false);
  expect(app.list()[0].tasks.map(task => task.content)).toEqual([item, "Plain step"]);
  const after = await show(a);
  expect(after.issue.owner).toBe(before.issue.owner);
  expect(after.issue.metadata?.["todo.status"]).toBe(before.issue.metadata?.["todo.status"]);
  const refused = await app.call({ op: "done", task: item });
  expect(refused.isError).toBe(true);
  expect(resultText(refused)).toMatch(/delegated/i);
  await closeRef(`v2test#${a}`, "delegate-closed-it");
  expect(await app.event("session_stop", { messages: [] })).toBeUndefined();
  expect((await app.call({ op: "done", task: item })).isError).toBeUndefined();
  expect(app.list()[0].tasks.map(task => task.status)).toEqual(["completed", "in_progress"]);
  expect(await commentsOf(a)).toHaveLength(0);
});

test("an item naming a ticket another session's delegate holds is still refused", async () => {
  const app = await begin();
  const a = await issue("Ticket A");
  await kata(["meta", "set", a, OMP_KEYS.subagent, "other-agent", "--json"]);
  await kata(["meta", "set", a, OMP_KEYS.session, "other-session", "--json"]);
  await app.call({ op: "init", list: [{ phase: "P", items: [`v2test#${a}: make the change`] }] });
  expect(notified(app, /belongs to a delegate/i)).toBe(true);
  expect((await show(a)).issue.metadata?.["todo.status"]).toBeUndefined();
});

test("an item omp lists in progress while its ticket's delegate holds it stays as the hand-back left it: no start, the needs-human flag kept, and the lead's done still works", async () => {
  const app = await begin();
  const a = await issue("Ticket A");
  await delegateTicket(app, a, "held-then-back");
  const item = `v2test#${a}: make the change`;
  expect((await app.call({ op: "init", list: [{ phase: "P", items: [item, "Plain step"] }] })).isError).toBeUndefined();
  expect((await show(a)).issue.metadata?.[OMP_KEYS.subagent]).toBe("held-then-back");
  const sessionFile = `${scratch}/held-then-back.jsonl`;
  await ran(app, "held-then-back", sessionFile);
  await app.emit("task:subagent:lifecycle", { id: "held-then-back", status: "completed", sessionFile });
  expect((await show(a)).issue.status).toBe("open");
  expect((await show(a)).issue.metadata?.["work.attention"]).toBe("needs-human");
  expect(await todoStatusOf(a)).toBe("pending");
  await app.edit([{ ...app.list()[0], tasks: [...app.list()[0].tasks, { content: "Another step", status: "pending" as const }] }]);
  expect(await todoStatusOf(a)).toBe("pending");
  expect((await show(a)).issue.metadata?.["work.attention"]).toBe("needs-human");
  expect((await app.call({ op: "done", task: item })).isError).toBeUndefined();
});

test("an item naming a ticket this session's delegate closed joins the plan as completed", async () => {
  const app = await begin();
  const a = await issue("Ticket A");
  await delegateTicket(app, a, "closed-first");
  await eventually(async () => (await show(a)).issue.metadata?.["todo.status"], "in_progress");
  const sessionFile = `${scratch}/closed-first.jsonl`;
  await ran(app, "closed-first", sessionFile);
  await closeRef(`v2test#${a}`, "delegate-closed-it");
  await app.emit("task:subagent:lifecycle", { id: "closed-first", status: "completed", sessionFile });
  const item = `v2test#${a}: make the change`;
  const result = await app.call({ op: "init", list: [{ phase: "P", items: [item] }] });
  expect(result.isError, resultText(result)).toBeUndefined();
  expect(notified(app, /already closed/i)).toBe(false);
  const named = [...app.entries].reverse().find((entry: any) => entry.data?.named)?.data.named;
  expect(named.map((task: any) => task.status)).toEqual(["completed"]);
});

test("an item naming a ticket this session's delegate closed joins the plan as completed after the delegate ran again without a tool", async () => {
  const app = await begin();
  const a = await issue("Ticket A");
  await delegateTicket(app, a, "closed-twice");
  const sessionFile = `${scratch}/closed-twice.jsonl`;
  await ran(app, "closed-twice", sessionFile);
  await closeRef(`v2test#${a}`, "delegate-closed-it");
  await app.emit("task:subagent:lifecycle", { id: "closed-twice", status: "completed", sessionFile });
  await app.emit("task:subagent:lifecycle", { id: "closed-twice", status: "started", sessionFile, parentToolCallId: "closed-twice", index: 0 });
  await app.emit("task:subagent:lifecycle", { id: "closed-twice", status: "completed", sessionFile });
  const result = await app.call({ op: "init", list: [{ phase: "P", items: [`v2test#${a}: make the change`] }] });
  expect(result.isError, resultText(result)).toBeUndefined();
  expect(notified(app, /already closed/i)).toBe(false);
  const named = [...app.entries].reverse().find((entry: any) => entry.data?.named)?.data.named;
  expect(named.map((task: any) => task.status)).toEqual(["completed"]);
});

test("an item added later that names a ticket this session's delegate closed joins the plan as completed and is not started", async () => {
  const app = await begin();
  const a = await issue("Ticket A");
  await delegateTicket(app, a, "closed-later");
  await eventually(async () => (await show(a)).issue.metadata?.["todo.status"], "in_progress");
  const sessionFile = `${scratch}/closed-later.jsonl`;
  await ran(app, "closed-later", sessionFile);
  await closeRef(`v2test#${a}`, "delegate-closed-it");
  await app.emit("task:subagent:lifecycle", { id: "closed-later", status: "completed", sessionFile });
  await app.call({ op: "init", list: [{ phase: "P", items: ["Plain step"] }] });
  const item = `v2test#${a}: make the change`;
  await app.edit([{ name: "P", tasks: [{ content: "Plain step", status: "pending" }, { content: item, status: "in_progress" }] }]);
  expect(notified(app, /already closed/i)).toBe(false);
  const named = [...app.entries].reverse().find((entry: any) => entry.data?.named)?.data.named;
  expect(named.map((task: any) => task.status)).toEqual(["completed"]);
});

test("a start on a ticket closed as a duplicate or superseded names the replacement; a wontfix close keeps the reopen advice", async () => {
  const target = `v2test#${await issue("Replacement")}`;
  const refused = async (close: string[], reason: string) => {
    const app = await begin();
    const a = await issue(`Ticket ${reason}`);
    await app.call({ op: "init", items: [`v2test#${a}: first step`, `v2test#${a}: second step`] });
    await kata(["close", `v2test#${a}`, ...close, "--json"]);
    await app.call({ op: "start", task: `v2test#${a}: second step` });
    const line = app.notices.map(args => String(args[0])).find(text => /already closed/i.test(text));
    expect(line, reason).toBeDefined();
    return { line: line!, ref: `v2test#${a}` };
  };
  const dup = await refused(["--duplicate-of", target, "--message", "Same work as the replacement ticket."], "duplicate");
  const successor = testKataMeets("0.27.0");
  if (successor) {
    expect(dup.line).toContain(`already closed as duplicate of ${target}`);
    expect(dup.line).toContain(`Name ${target} as the ticket instead`);
    expect(dup.line).not.toContain("Reopen it yourself");
  } else {
    expect(dup.line).toContain("Reopen it yourself if the work continues");
    expect(dup.line).not.toContain("Name ");
  }
  const sup = await refused(["--superseded-by", target, "--message", "The replacement ticket covers it now."], "superseded");
  if (successor) expect(sup.line).toContain(`already closed as superseded by ${target}`);
  else expect(sup.line).toContain("Reopen it yourself if the work continues");
  const wont = await refused(["--wontfix", "--message", "Decided against it, since the change would break the public interface for no gain here."], "wontfix");
  expect(wont.line).toContain("Reopen it yourself if the work continues");
  expect(wont.line).not.toContain("Name ");
});

test("a start on a ticket closed as a duplicate of a ticket that is closed too keeps the reopen advice", async () => {
  if (!testKataMeets("0.27.0")) return;
  const target = `v2test#${await issue("Replacement")}`;
  const app = await begin();
  const a = await issue("Ticket duplicate closed");
  await app.call({ op: "init", items: [`v2test#${a}: first step`, `v2test#${a}: second step`] });
  await kata(["close", `v2test#${a}`, "--duplicate-of", target, "--message", "Same work as the replacement ticket.", "--json"]);
  await kata(["close", target, "--wontfix", "--message", "Decided against it, since the change would break the public interface for no gain here.", "--json"]);
  await app.call({ op: "start", task: `v2test#${a}: second step` });
  const line = app.notices.map(args => String(args[0])).find(text => /already closed/i.test(text))!;
  expect(line).toContain(`already closed as duplicate of ${target}, which is closed too`);
  expect(line).toContain("Reopen it yourself if the work continues");
  expect(line).not.toContain("Name ");
});

test("an item naming a ticket someone else closed after this session's delegate failed its assignment is refused as closed", async () => {
  const app = host({ before: (args: string[]) => touches(args, OMP_KEYS.subagent) ? { code: 1, stdout: "", stderr: "delegation service permission denied" } : undefined });
  await app.event("session_start");
  const a = await issue("Ticket A");
  const sessionFile = `${scratch}/failed-closed.jsonl`;
  await app.event("tool_call", { toolName: "task", toolCallId: "failed-closed", input: { name: "Worker", task: `Work v2test#${a}: make the change.` } });
  await app.emit("task:subagent:lifecycle", { id: "failed-closed", status: "started", sessionFile, parentToolCallId: "failed-closed", index: 0 });
  await app.emit("task:subagent:lifecycle", { id: "failed-closed", status: "completed", sessionFile });
  await closeRef(`v2test#${a}`, "closed by a person");
  await app.call({ op: "init", list: [{ phase: "P", items: [`v2test#${a}: make the change`] }] });
  expect(notified(app, /already closed/i)).toBe(true);
});

test("an item naming a ticket someone else closed after this session's delegate handed it back is refused as closed", async () => {
  const app = await begin();
  const a = await issue("Ticket A");
  await delegateTicket(app, a, "back-then-closed");
  const sessionFile = `${scratch}/back-then-closed.jsonl`;
  await ran(app, "back-then-closed", sessionFile);
  await app.emit("task:subagent:lifecycle", { id: "back-then-closed", status: "completed", sessionFile });
  await closeRef(`v2test#${a}`, "closed by a person");
  await app.call({ op: "init", list: [{ phase: "P", items: [`v2test#${a}: make the change`] }] });
  expect(notified(app, /already closed/i)).toBe(true);
});

test("an item naming a ticket another session's delegate took after this session's delegate failed its assignment is refused", async () => {
  const app = host({ before: (args: string[]) => touches(args, OMP_KEYS.subagent) ? { code: 1, stdout: "", stderr: "delegation service permission denied" } : undefined });
  await app.event("session_start");
  const a = await issue("Ticket A");
  await app.event("tool_call", { toolName: "task", toolCallId: "failed-first", input: { name: "Worker", task: `Work v2test#${a}: make the change.` } });
  await app.emit("task:subagent:lifecycle", { id: "failed-first", status: "started", sessionFile: `${scratch}/failed-first.jsonl`, parentToolCallId: "failed-first", index: 0 });
  await kata(["meta", "set", a, OMP_KEYS.subagent, "other-agent", "--json"]);
  await kata(["meta", "set", a, OMP_KEYS.session, "other-session", "--json"]);
  await app.call({ op: "init", list: [{ phase: "P", items: [`v2test#${a}: make the change`] }] });
  expect(notified(app, /belongs to a delegate/i)).toBe(true);
  expect((await show(a)).issue.metadata?.["todo.status"]).toBeUndefined();
});

test("a finished plan of ticket items leaves the plan, the view and the saved snapshot once a new plan replaces it, also after a restart", async () => {
  const app = await begin();
  const a = await issue("Ticket A");
  const b = await issue("Ticket B");
  const first = `v2test#${a}: write the script`;
  const second = `v2test#${b}: bump the version`;
  await app.call({ op: "init", items: [first] });
  expect((await app.call({ op: "done", task: first })).isError).toBeUndefined();
  await closeRef(`v2test#${a}`, "first plan check");
  // The plugin knows the ticket closed once a session start reads it.
  const live = host({ sid: app.sid, entries: structuredClone(app.entries) });
  await live.event("session_start");
  await live.edit(app.list());
  const replaced = await live.call({ op: "init", items: [second] });
  expect(replaced.isError, resultText(replaced)).toBeUndefined();
  const view = resultText(await live.call({ op: "view" }));
  expect(view).toContain("bump the version");
  expect(view).not.toContain("write the script");
  const named = (entries: any[]) => [...entries].reverse().find((entry: any) => entry.data?.named)?.data.named.map((task: any) => task.content);
  expect(named(live.entries)).toEqual([second]);
  const resumed = host({ sid: live.sid, entries: structuredClone(live.entries) });
  await resumed.event("session_start");
  await resumed.edit(live.list());
  const after = resultText(await resumed.call({ op: "view" }));
  expect(after).toContain("bump the version");
  expect(after).not.toContain("write the script");
});

test("a done item of the plan parent's ticket that omp's list left out keeps the item, so the parent is marked completed when the plain task completes", async () => {
  const { app, ticket, item } = await claimedParent();
  await app.call({ op: "init", items: [item, "Add the ignore file"] });
  expect((await app.call({ op: "done", task: item })).isError).toBeUndefined();
  expect(await todoStatusOf(ticket)).not.toBe("completed");
  await app.edit([{ name: "Tasks", tasks: [{ content: "Add the ignore file", status: "in_progress" }] }]);
  await closeChild(ticket);
  expect((await app.call({ op: "done", task: "Add the ignore file" })).isError).toBeUndefined();
  expect(await todoStatusOf(ticket)).toBe("completed");
});

test("a done item whose ticket is still open stays in the plan after omp's list leaves it out, until a person's close of the ticket is read", async () => {
  const app = await begin();
  const a = await issue("Ticket A");
  const item = `v2test#${a}: write the script`;
  await app.call({ op: "init", items: [item, "update the docs"] });
  expect((await app.call({ op: "done", task: item })).isError).toBeUndefined();
  const rest = [{ name: "Tasks", tasks: [{ content: "update the docs", status: "in_progress" as const }] }];
  await app.edit(rest);
  const named = (entries: any[]) => [...entries].reverse().find((entry: any) => entry.data?.plan)?.data.named?.map((task: any) => task.content) ?? [];
  expect(named(app.entries)).toContain(item);
  await closeRef(`v2test#${a}`, "closed by a person");
  await app.edit([{ name: "Tasks", tasks: [{ content: "update the docs", status: "pending" as const }] }]);
  await app.edit(rest);
  expect(named(app.entries)).toContain(item);
  const resumed = host({ sid: app.sid, entries: structuredClone(app.entries) });
  await resumed.event("session_start");
  await resumed.edit(rest);
  expect(named(resumed.entries)).not.toContain(item);
});

test("finished ticket items whose tickets the lead closed in the shell leave the plan once a new plan replaces it, within one session", async () => {
  const app = await begin();
  const a = await issue("Ticket A");
  const b = await issue("Ticket B");
  const c = await issue("Ticket C");
  const first = `v2test#${a}: write the script`, third = `v2test#${c}: ship it`, second = `v2test#${b}: bump the version`;
  await app.call({ op: "init", items: [first, third] });
  expect((await app.call({ op: "done", task: first })).isError).toBeUndefined();
  await app.edit([{ name: "Tasks", tasks: [{ content: third, status: "in_progress" as const }] }]);
  await closeRef(`v2test#${a}`, "closed in the shell");
  await app.event("tool_result", { toolName: "bash", input: { command: `kata close v2test#${a} --done --message m --test t`, cwd }, content: [], isError: false });
  expect((await app.call({ op: "done", task: third })).isError).toBeUndefined();
  await closeRef(`v2test#${c}`, "closed in the shell");
  await app.event("tool_result", { toolName: "bash", input: { command: `kata close v2test#${c} --done --message m --test t`, cwd }, content: [], isError: false });
  const replaced = await app.call({ op: "init", items: [second] });
  expect(replaced.isError, resultText(replaced)).toBeUndefined();
  const named = [...app.entries].reverse().find((entry: any) => entry.data?.named)?.data.named.map((task: any) => task.content);
  expect(named).toEqual([second]);
  const view = resultText(await app.call({ op: "view" }));
  expect(view).toContain("bump the version");
  expect(view).not.toContain("write the script");
  expect(view).not.toContain("ship it");
});

test("a ticket's last item saved as completed while Kata stops answering after its done comment landed warns about the status write alone", async () => {
  let unreachable = false;
  const app = host({ before: (args: string[]) => unreachable && args.includes("todo.status") ? down() : undefined });
  await app.event("session_start");
  const a = await issue("Ticket A");
  await app.call({ op: "init", items: [`v2test#${a}: write the script`] });
  const phases = app.list();
  phases[0].tasks[0].status = "completed";
  unreachable = true;
  await app.edit(phases);
  expect(await commentsOf(a)).toHaveLength(1);
  expect(await todoStatusOf(a)).not.toBe("completed");
  const warnings = app.mirrorFailures().map(args => String(args[0]));
  expect(warnings).toHaveLength(1);
  expect(warnings[0]).toContain("todo.status");
  expect(warnings[0]).not.toContain("did not take the latest change");
  unreachable = false;
});

test("a ticket's last item saved as completed while Kata's hub cannot be reached after its done comment landed names the hub", async () => {
  let unreachable = false;
  const app = host({ before: (args: string[]) => unreachable && args.includes("todo.status") ? federationOffline() : undefined });
  await app.event("session_start");
  const a = await issue("Ticket A");
  await app.call({ op: "init", items: [`v2test#${a}: write the script`] });
  const phases = app.list();
  phases[0].tasks[0].status = "completed";
  unreachable = true;
  await app.edit(phases);
  const warnings = app.mirrorFailures().map(args => String(args[0]));
  expect(warnings).toHaveLength(1);
  expect(warnings[0]).toContain("Kata's hub is unreachable");
  expect(warnings[0]).toContain("todo.status");
  unreachable = false;
});

test("a ticket item started while Kata's hub cannot be reached says the hub is unreachable and the change stays in the list", async () => {
  let offline = false;
  const app = host({ before: (args: string[]) => offline && args[0] === "claim" ? federationOffline() : undefined });
  await app.event("session_start");
  const [a, b] = [await issue("Ticket A"), await issue("Ticket B")];
  await app.call({ op: "init", list: namingPlan(a, b) });
  const phases = app.list();
  phases[1].tasks[0].status = "in_progress";
  offline = true;
  await app.edit(phases);
  const warnings = app.mirrorFailures().map(args => String(args[0]));
  expect(warnings).toHaveLength(1);
  expect(warnings[0]).toContain("Kata's hub is unreachable");
  expect(warnings[0]).toContain("the next change tries again");
  expect(warnings[0]).not.toContain("Kata is unreachable");
  expect((await show(b)).issue.owner).toBeUndefined();
  offline = false;
});
