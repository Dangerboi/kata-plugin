import { expect, test } from "bun:test";
import { eventually, finishes, holdKata, holdNext, shortened } from "../support/kata-fixture";
import { v2Fixture } from "./v2-fixture";
import { OMP_KEYS } from "../support/host-keys";
import { rawOmpHost, touches } from "./omp-host";
import { LIMITS as OMP_LIMITS } from "../../plugins/oh-my-pi/core/limits";
import { MINIMUM_VERSION } from "../../core/kata-cli";
import { KATA_SUBCOMMANDS } from "../../core/session-status";

// The omp adapter against a real Kata, on omp's native `todo`: the backend's `apply` that refuses calls before they commit and the mirror that follows
// the list into Kata (the todo backend's `replace`). Edge cases of both, one behaviour per test.
const quick = (body: () => Promise<void>) => shortened(OMP_LIMITS, "todoApplyMs", 2000, body);
const { show, refOf, childRef, issueOf, labelsOf, titles, issue, host, down, total, commentsOf, sessionParents, closesOf, scratch, kata, message, run, cwd, unique, throttledClose } = v2Fixture();

// A pre-existing plan task (todo.phase set), as an earlier session's mirror leaves it; `issue` suffixes the title.
const planTask = (title: string, parent: string) => issue(title, { parent, meta: ["todo.phase=Tasks", "todo.status=pending"] });

test("done on a task whose Kata child is open is refused with the child's ref and the close command, leaving Kata and omp's list as they were", async () => {
  const app = host(); await app.event("session_start");
  const parent = await app.init(["Write parser", "Write docs"]);
  const child = await childRef(parent, "Write parser");
  const before = app.list();
  const refused = await app.call({ op: "done", task: "Write parser" });
  expect(refused.isError).toBe(true);
  const text = refused.content[0].text;
  expect(text).toContain(`is open in Kata as ${child}`);
  expect(text).not.toContain("--reviewed-paths");
  expect(text).toContain(`kata close ${child}`);
  expect((await issueOf(child)).status).toBe("open");
  expect(app.mirrorFailures()).toEqual([]);
  expect(app.list()).toEqual(before);
});

test("done passes after the child's close, and Kata keeps that close with its evidence", async () => {
  const app = host(); await app.event("session_start");
  const parent = await app.init(["Write parser", "Write docs"]);
  const child = await childRef(parent, "Write parser");
  expect((await app.call({ op: "done", task: "Write parser" })).isError).toBe(true);
  await app.close("Write parser");
  const done = await app.call({ op: "done", task: "Write parser" });
  expect(done.isError, done.content[0].text).toBeUndefined();
  expect(app.list()[0]!.tasks.find(t => t.content === "Write parser")!.status).toBe("completed");
  expect(await issueOf(child)).toMatchObject({ status: "closed", closed_reason: "done" });
  const closes = await closesOf(child);
  expect(closes).toHaveLength(1);
  expect(closes[0].payload.reason).toBe("done");
});

test("omp completes /kata subcommands", async () => {
  const app = host(); await app.event("session_start");
  const names = (prefix: string) => app.commands.get("kata").getArgumentCompletions(prefix)?.map((c: any) => c.value) ?? null;
  expect(names("")).toEqual([...KATA_SUBCOMMANDS]);
  expect(names("in")).toEqual(["inbox"]);
  expect(names("zz")).toBeNull();
});

const PR = "https://github.com/o/r/pull/9";

test("done on a task whose issue names an open PR is accepted and parks it: open, completed, waiting on the merge, one comment", async () => {
  const app = host(); await app.event("session_start");
  const parent = await app.init(["Ship feature", "Other"]);
  const child = await childRef(parent, "Ship feature");
  await kata(["meta", "set", child, "work.pr_url", PR, "--json"]);
  const done = await app.call({ op: "done", task: "Ship feature" });
  expect(done.isError, done.content[0]?.text).toBeUndefined();
  const shown = await issueOf(child);
  expect(shown.status).toBe("open");
  expect(shown.metadata).toMatchObject({ "todo.status": "completed", "work.attention": "needs-human", "work.attention_msg": `Waiting on merge of ${PR}` });
  expect(await labelsOf(child)).not.toContain("needs-review");
  expect((await commentsOf(child)).filter((c: any) => JSON.stringify(c).includes(PR))).toHaveLength(1);
  expect(app.mirrorFailures()).toEqual([]);
  // The task is still open for the parent: the other task's close does not close it.
  await app.close("Other");
  await app.call({ op: "done", task: "Other" });
  expect((await issueOf(parent)).status).toBe("open");
  // The session's end leaves the parent open while the PR task is parked.
  await app.event("session_stop");
  expect((await issueOf(parent)).status).toBe("open");
  // A fresh host restoring the same session writes no second PR comment.
  const resumed = host({ sid: app.sid, entries: JSON.parse(JSON.stringify(app.entries)) });
  await resumed.event("session_start");
  expect((await commentsOf(child)).filter((c: any) => JSON.stringify(c).includes(PR))).toHaveLength(1);
  expect((await issueOf(child)).metadata).toMatchObject({ "work.attention": "needs-human" });
  // After the merge the agent closes the task with the PR as evidence; the session's end then closes the parent.
  await kata(["close", child, "--done", "--message", message, "--pr", PR, "--json"]);
  await resumed.event("session_stop");
  await eventually(async () => (await issueOf(parent)).status, "closed");
});

test("a parked task does not block an init that leaves it out", async () => {
  const app = host(); await app.event("session_start");
  const parent = await app.init(["Ship feature", "Other"]);
  const child = await childRef(parent, "Ship feature");
  await kata(["meta", "set", child, "work.pr_url", PR, "--json"]);
  expect((await app.call({ op: "done", task: "Ship feature" })).isError).toBeUndefined();
  const init = await app.call({ op: "init", items: ["Other"] });
  expect(init.isError, init.content[0]?.text).toBeUndefined();
  // Left out of the list, it is forgotten, not closed: it waits on its merge under the parent.
  expect(await issueOf(child)).toMatchObject({ status: "open", metadata: { "todo.status": "completed", "work.attention": "needs-human" } });
  expect(app.mirrorFailures()).toEqual([]);
});

test("omp's list removal of a parked task forgets it: the issue stays open, waiting on its merge", async () => {
  const app = host(); await app.event("session_start");
  const parent = await app.init(["Ship feature", "Other"]);
  const child = await childRef(parent, "Ship feature");
  await kata(["meta", "set", child, "work.pr_url", PR, "--json"]);
  expect((await app.call({ op: "done", task: "Ship feature" })).isError).toBeUndefined();
  const removed = await app.call({ op: "rm", task: "Ship feature" });
  expect(removed.isError).toBeUndefined();
  // The mirror runs after the call answers, so its line comes with the next one.
  expect(JSON.stringify([removed, await app.call({ op: "view" })])).toContain("stay open in Kata");
  expect(await issueOf(child)).toMatchObject({ status: "open", metadata: { "todo.status": "completed", "work.attention": "needs-human" } });
});

test("a parked task that omp's list sets back to pending is unparked in Kata", async () => {
  const app = host(); await app.event("session_start");
  const parent = await app.init(["Ship feature", "Other"]);
  const child = await childRef(parent, "Ship feature");
  await kata(["meta", "set", child, "work.pr_url", PR, "--json"]);
  expect((await app.call({ op: "done", task: "Ship feature" })).isError).toBeUndefined();
  const list = app.list();
  list[0]!.tasks.find(t => t.content === "Ship feature")!.status = "pending";
  await app.edit(list);
  const shown = await issueOf(child);
  expect(shown.status).toBe("open");
  expect(shown.metadata["todo.status"]).toBe("pending");
  expect(shown.metadata["work.attention"]).toBe("ok");
});

test("unparking a task keeps a question a person put over its wait", async () => {
  const app = host(); await app.event("session_start");
  const parent = await app.init(["Ship feature", "Other"]);
  const child = await childRef(parent, "Ship feature");
  await kata(["meta", "set", child, "work.pr_url", PR, "--json"]);
  expect((await app.call({ op: "done", task: "Ship feature" })).isError).toBeUndefined();
  await kata(["meta", "set", child, "work.attention_msg", "Which API do I keep?", "--json"]);
  const list = app.list();
  list[0]!.tasks.find(t => t.content === "Ship feature")!.status = "pending";
  await app.edit(list);
  expect((await issueOf(child)).metadata).toMatchObject({ "work.attention": "needs-human", "work.attention_msg": "Which API do I keep?" });
});

test("a parked task parks again on a new PR after start and done", async () => {
  const PR2 = "https://github.com/o/r/pull/10";
  const app = host(); await app.event("session_start");
  const parent = await app.init(["Ship feature", "Other"]);
  const child = await childRef(parent, "Ship feature");
  await kata(["meta", "set", child, "work.pr_url", PR, "--json"]);
  expect((await app.call({ op: "done", task: "Ship feature" })).isError).toBeUndefined();
  expect((await app.call({ op: "start", task: "Ship feature" })).isError).toBeUndefined();
  expect((await issueOf(child)).metadata).toMatchObject({ "todo.status": "in_progress" });
  await kata(["meta", "set", child, "work.pr_url", PR2, "--json"]);
  const again = await app.call({ op: "done", task: "Ship feature" });
  expect(again.isError, again.content[0]?.text).toBeUndefined();
  expect((await issueOf(child)).metadata).toMatchObject({ "todo.status": "completed", "work.attention": "needs-human", "work.attention_msg": `Waiting on merge of ${PR2}` });
  expect((await commentsOf(child)).filter((c: any) => JSON.stringify(c).includes(PR2))).toHaveLength(1);
  expect(app.mirrorFailures()).toEqual([]);
});

test("a task already labeled needs-review is parked on its PR and loses the label", async () => {
  const app = host(); await app.event("session_start");
  const parent = await app.init(["Ship feature", "Other"]);
  const child = await childRef(parent, "Ship feature");
  const list = app.list();
  list[0]!.tasks[0]!.status = "completed";
  await app.edit(list);
  expect(await labelsOf(child)).toContain("needs-review");
  await kata(["meta", "set", child, "work.pr_url", PR, "--json"]);
  list[0]!.tasks[0]!.status = "pending";
  await app.edit(list);
  const done = await app.call({ op: "done", task: "Ship feature" });
  expect(done.isError, done.content[0]?.text).toBeUndefined();
  expect((await issueOf(child)).metadata).toMatchObject({ "todo.status": "completed", "work.attention": "needs-human" });
  expect(await labelsOf(child)).not.toContain("needs-review");
});

for (const url of ["http://github.com/o/r/pull/9", "not a url"]) test(`done on a task whose work.pr_url is ${JSON.stringify(url)} is still refused`, async () => {
  const app = host(); await app.event("session_start");
  const parent = await app.init(["Ship feature", "Other"]);
  const child = await childRef(parent, "Ship feature");
  await kata(["meta", "set", child, "work.pr_url", url, "--json"]);
  const refused = await app.call({ op: "done", task: "Ship feature" });
  expect(refused.isError).toBe(true);
  expect(refused.content[0].text).toContain(`kata close ${child}`);
});

test("an init with no op that leaves out an open task is refused like op init, naming it", async () => {
  const app = host(); await app.event("session_start");
  const parent = await app.init(["Write parser", "Write docs"]);
  const before = app.list();
  const refused = await app.call({ list: [{ phase: "Tasks", items: ["Write parser", "Ship it"] }] });
  expect(refused.isError).toBe(true);
  expect(refused.content[0].text).toContain("Write docs");
  expect(refused.content[0].text).toContain("still open in Kata");
  expect(app.list()).toEqual(before);
  expect(await titles(parent)).toEqual(["Write docs", "Write parser"]);
});

test("a dropped task can then be left out of an init", async () => {
  const app = host(); await app.event("session_start");
  const parent = await app.init(["Write parser", "Write docs"]);
  expect((await app.call({ op: "drop", task: "Write docs" })).isError).toBeUndefined();
  const init = await app.call({ op: "init", items: ["Write parser"] });
  expect(init.isError, init.content[0]?.text).toBeUndefined();
  expect((await issueOf(await childRef(parent, "Write parser"))).status).toBe("open");
});

test("a user's /todo edit marking an open task completed labels it needs-review with one comment, once, and leaves it open", async () => {
  const app = host(); await app.event("session_start");
  const parent = await app.init(["Write parser", "Write docs"]);
  const child = await childRef(parent, "Write parser");
  const list = app.list();
  list[0]!.tasks[0]!.status = "completed";
  list[0]!.tasks[1]!.status = "in_progress";
  await app.edit(list);
  expect(await labelsOf(child)).toContain("needs-review");
  expect(await commentsOf(child)).toHaveLength(1);
  expect((await issueOf(child)).status).toBe("open");
  // A second sync that still holds the task completed (another task changed, so omp sends the list again) adds nothing.
  list[0]!.tasks[1]!.status = "pending";
  await app.edit(list);
  expect(await commentsOf(child)).toHaveLength(1);
  expect((await labelsOf(child)).filter(l => l === "needs-review")).toHaveLength(1);
  expect((await issueOf(child)).status).toBe("open");
});

for (const op of ["drop", "rm"] as const) test(`native ${op} closes the task's child wontfix`, async () => {
  const app = host(); await app.event("session_start");
  const parent = await app.init(["Write parser", "Write docs", "Write tests"]);
  const child = await childRef(parent, "Write docs");
  expect((await app.call({ op, task: "Write docs" })).isError).toBeUndefined();
  expect(await issueOf(child)).toMatchObject({ status: "closed", closed_reason: "wontfix" });
  expect((await issueOf(await childRef(parent, "Write tests"))).status).toBe("open");
});

type Binding = "KATA_REF" | "/todo ref";
const bindings: Binding[] = ["KATA_REF", "/todo ref"];
async function startUnder(parent: string, binding: Binding) {
  if (binding === "KATA_REF") process.env.KATA_REF = parent;
  const app = host(); await app.event("session_start");
  if (binding === "/todo ref") await app.event("input", { text: `/todo ref ${parent}`, source: "interactive" });
  return app;
}

for (const binding of bindings) test(`a task omp's list never held stays open when the list starts empty under a ${binding} parent and another task is appended`, async () => {
  const parent = refOf(await issue("Explicit parent"));
  const existing = refOf(await planTask("Existing work", parent));
  const app = await startUnder(parent, binding);
  const appended = await app.call({ op: "append", items: ["Fresh work"] });
  expect(appended.isError, appended.content[0].text).toBeUndefined();
  expect((await issueOf(existing)).status).toBe("open");
  expect(await titles(parent)).toEqual([(await issueOf(existing)).title, "Fresh work"]);
});

test("/todo ref makes the issue the plan parent before the first init, whose tasks become its children", async () => {
  const parent = refOf(await issue("Explicit parent"));
  const app = host(); await app.event("session_start");
  await app.event("input", { text: `/todo ref ${parent}`, source: "interactive" });
  expect(app.notices.at(-1)![0]).toContain(parent);
  const init = await app.call({ op: "init", items: ["Fresh one", "Fresh two"] });
  expect(init.isError, init.content[0].text).toBeUndefined();
  expect(await titles(parent)).toEqual(["Fresh one", "Fresh two"]);
  expect(await sessionParents(app.sid)).toHaveLength(0);
});

test("after /todo ref an init that leaves out the parent's open child is refused", async () => {
  const parent = refOf(await issue("Explicit parent"));
  const existing = refOf(await planTask("Existing work", parent));
  const app = host(); await app.event("session_start");
  await app.event("input", { text: `/todo ref ${parent}`, source: "interactive" });
  const refused = await app.call({ op: "init", items: ["Fresh one"] });
  expect(refused.isError).toBe(true);
  expect(refused.content[0].text).toContain("Existing work");
  expect(app.list()).toEqual([]);
  expect((await issueOf(existing)).status).toBe("open");
  expect(await titles(parent)).toEqual([(await issueOf(existing)).title]);
});

test("with todo.backend native the plugin neither asks `apply` nor mirrors and says so once; switching back mirrors the current list", async () => {
  const app = host(); await app.event("session_start");
  const parent = await app.init(["Write parser", "Write docs"]);
  const child = await childRef(parent, "Write parser");
  const docs = await childRef(parent, "Write docs");
  await app.backend("native");
  const done = await app.call({ op: "done", task: "Write parser" });
  expect(done.isError, done.content[0].text).toBeUndefined();
  expect((await app.call({ op: "append", items: ["Write tests"] })).isError).toBeUndefined();
  expect((await app.call({ op: "rm", task: "Write docs" })).isError).toBeUndefined();
  expect((await issueOf(child)).status).toBe("open");
  expect(await labelsOf(child)).not.toContain("needs-review");
  expect(await titles(parent)).toEqual(["Write docs", "Write parser"]);
  expect(app.notices.filter(n => /todo backend/i.test(String(n[0])))).toHaveLength(1);

  await app.backend("kata");
  expect(await issueOf(docs)).toMatchObject({ status: "closed", closed_reason: "wontfix" });
  expect((await issueOf(docs)).metadata["todo.removed"]).toBe(true);
  expect((await issueOf(await childRef(parent, "Write tests"))).status).toBe("open");
  expect(await labelsOf(child)).toContain("needs-review");
  expect(app.notices.filter(n => /todo backend/i.test(String(n[0])))).toHaveLength(1);
});

test("of several calls in one message only the done whose child was closed beforehand passes", async () => {
  const app = host(); await app.event("session_start");
  const parent = await app.init(["Write parser", "Write docs"]);
  const closedChild = await childRef(parent, "Write parser"), openChild = await childRef(parent, "Write docs");
  await app.close("Write parser");
  const [first, second] = await app.batch([{ op: "done", task: "Write parser" }, { op: "done", task: "Write docs" }]);
  expect(first!.isError, first!.content[0].text).toBeUndefined();
  expect(second!.isError).toBe(true);
  expect(second!.content[0].text).toContain(`is open in Kata as ${openChild}`);
  const statuses = Object.fromEntries(app.list()[0]!.tasks.map(t => [t.content, t.status]));
  expect(statuses["Write parser"]).toBe("completed");
  expect(statuses["Write docs"]).not.toBe("completed");
  expect((await issueOf(closedChild)).status).toBe("closed");
  expect((await issueOf(openChild)).status).toBe("open");
});

test("a task closed in Kata earlier in the same message is accepted as done: omp asks when the call commits", async () => {
  const app = host(); await app.event("session_start");
  const parent = await app.init(["Write parser", "Write docs"]);
  const parserRef = await childRef(parent, "Write parser");
  const [done] = await app.batch([() => app.close("Write parser"), { op: "done", task: "Write parser" }]);
  expect(done!.isError, done!.content[0].text).toBeUndefined();
  expect((await issueOf(parserRef)).status).toBe("closed");
  expect(app.list()[0]!.tasks.find(t => t.content === "Write parser")!.status).toBe("completed");
  expect(await labelsOf(parserRef)).not.toContain("needs-review");
});

test("an accepted done that omp does not commit leaves the task closed in Kata: the resend of the old list reopens nothing", async () => {
  const app = host(); await app.event("session_start");
  const parent = await app.init(["Write parser", "Write docs"]);
  const child = await childRef(parent, "Write docs");
  await app.close("Write docs");
  const before = app.list(), commentsBefore = (await commentsOf(child)).length;
  // The call is aborted after `apply` accepted it: omp keeps its list and resends it.
  app.beforeCommit = () => true;
  const mark = app.calls.length;
  const result = await app.call({ op: "done", task: "Write docs" });
  expect(result.isError).toBe(true);
  expect(result.content[0].text).toContain("The call was aborted while todo backend");
  expect(app.list()).toEqual(before);
  expect(app.mirrorFailures()).toEqual([]);
  expect(await issueOf(child)).toMatchObject({ status: "closed", closed_reason: "done" });
  expect(await labelsOf(child)).not.toContain("needs-review");
  expect(await commentsOf(child)).toHaveLength(commentsBefore);
  expect(app.calls.slice(mark).filter(c => c[0] === "reopen")).toEqual([]);
});

test("a lead's done naming two tasks, one still open in Kata, is refused naming the open one", async () => {
  const app = host(); await app.event("session_start");
  const parent = await app.init(["Write parser", "Write docs"]);
  const closedRef = await childRef(parent, "Write parser"), openRef = await childRef(parent, "Write docs");
  await app.close("Write parser");
  const before = app.list();
  const refused = await app.call({ op: "done", task: ["Write parser", "Write docs"] });
  expect(refused.isError).toBe(true);
  expect(refused.details.uncommitted).toBe("refused");
  expect(refused.content[0].text).toContain(`"Write docs" is open in Kata as ${openRef}`);
  expect(refused.content[0].text).not.toContain(closedRef);
  expect(app.list()).toEqual(before);
  expect((await issueOf(openRef)).status).toBe("open");
});

test("a delegate's todo with no assignment is neither asked nor mirrored", async () => {
  const lead = host(); await lead.event("session_start");
  const parent = await lead.init(["Lead task"]);
  const delegate = host({ agent: { kind: "sub", id: "unassigned-delegate", parentId: lead.ctx.agent.id } });
  const before = await total();
  expect((await delegate.call({ op: "init", items: ["Own task", "Other task"] })).isError).toBeUndefined();
  expect((await delegate.call({ op: "done", task: "Own task" })).isError).toBeUndefined();
  expect(await total()).toBe(before);
  expect(await sessionParents(delegate.sid)).toHaveLength(0);
  expect(await titles(parent)).toEqual(["Lead task"]);
  expect(delegate.mirrorFailures()).toEqual([]);
});

test("a delegate whose assignment failed and is retried by its first todo call is guarded by it: done on an open task is refused", async () => {
  let failed = false;
  const lead = host({ before: (args: string[]) => {
    if (failed || !touches(args, OMP_KEYS.subagent)) return;
    failed = true;
    return { code: 1, stdout: "", stderr: "delegation service permission denied" };
  } });
  await lead.event("session_start");
  const parent = await lead.init(["Delegated plan task"]);
  const assigned = await childRef(parent, "Delegated plan task");
  const sessionFile = `${scratch}/retried-assignment.jsonl`;
  await lead.emit("task:subagent:lifecycle", { id: "retried-assignment", status: "started", sessionFile, description: "Delegated plan task" });
  expect(failed).toBe(true);
  // The delegate has no assignment until its next use retries it; its todo call is that next use.
  const open = await planTask("Delegate step", assigned);
  const title = (await issueOf(`v2test#${open}`)).title;
  const worker = host({ sessionFile, agent: { kind: "sub", id: "retried-assignment", parentId: lead.ctx.agent.id } });
  const refused = await worker.call({ op: "done", task: title });
  expect(refused.isError).toBe(true);
  expect(refused.content[0].text).toContain(`v2test#${open}`);
  expect((await issueOf(`v2test#${open}`)).status).toBe("open");
});

test("a delegate's refusal reads like the lead's for the same case: a done on a task still open in Kata", async () => {
  const lead = host(); await lead.event("session_start");
  const parent = await lead.init(["Delegated plan task", "Own task"]);
  const assigned = await childRef(parent, "Delegated plan task");
  const sessionFile = `${scratch}/same-wording.jsonl`;
  await lead.emit("task:subagent:lifecycle", { id: "same-wording", status: "started", sessionFile, description: "Delegated plan task" });
  const step = await planTask("Same step", assigned);
  const title = (await issueOf(`v2test#${step}`)).title;
  const worker = host({ sessionFile, agent: { kind: "sub", id: "same-wording", parentId: lead.ctx.agent.id } });
  const delegated = (await worker.call({ op: "done", task: title })).content[0].text as string;
  const own = (await lead.call({ op: "done", task: "Own task" })).content[0].text as string;
  const ownRef = await childRef(parent, "Own task");
  // Refs and titles differ per plan, and omp flattens the lead's reason to one line and adds its own prefix and list: the wording is the same.
  const wording = (text: string, ref: string, name: string) => text.replaceAll(ref, "<ref>").replaceAll(name, "<task>").replace(/\s+/g, " ").trim();
  const reason = wording(own, ownRef, "Own task").replace(/^Todo backend "kata" did not accept this change: /, "").replace(/ Remaining items.*$/, "");
  expect(reason).toBe(wording(delegated, `v2test#${step}`, title));
});

test("a mirror while Kata is unreachable does not throw, and the change lands in Kata on the next change once it answers", async () => {
  let unreachable = false;
  const app = host({ before: (args: string[]) => unreachable && (args[0] === "create" || args[0] === "show") ? down() : undefined });
  await app.event("session_start");
  unreachable = true;
  const before = await total();
  const init = await app.call({ op: "init", items: ["Write parser", "Write docs"] });
  expect(init.isError, init.content[0].text).toBeUndefined();
  // The outage is told once, as an outage; no other warning.
  expect(app.warnings().map(args => String(args[0]))).toEqual([expect.stringContaining("Kata is unreachable")]);
  expect(await total()).toBe(before);

  unreachable = false;
  const appended = await app.call({ op: "append", items: ["Write tests"] });
  expect(appended.isError, appended.content[0].text).toBeUndefined();
  expect(app.warnings()).toHaveLength(1);
  const [parent] = await sessionParents(app.sid);
  expect(await titles(parent.qualified_id)).toEqual(["Write docs", "Write parser", "Write tests"]);
});

test("an init with an empty list is refused while tasks are open, and closes nothing", async () => {
  const app = host(); await app.event("session_start");
  const parent = await app.init(["Write parser", "Write docs"]);
  const before = app.list();
  const refused = await app.call({ op: "init", list: [] });
  expect(refused.isError).toBe(true);
  expect(refused.content[0].text).toContain("Write parser");
  expect(refused.content[0].text).toContain("Write docs");
  expect(app.list()).toEqual(before);
  for (const title of ["Write parser", "Write docs"]) expect((await issueOf(await childRef(parent, title))).status).toBe("open");
});

test("after /todo ref the init refusal for a child omp never listed advises append then drop, and following it works end to end", async () => {
  const parent = refOf(await issue("Explicit parent"));
  const existing = refOf(await planTask("Existing work", parent));
  const existingTitle = (await issueOf(existing)).title;
  const app = host(); await app.event("session_start");
  await app.event("input", { text: `/todo ref ${parent}`, source: "interactive" });
  const refused = await app.call({ op: "init", items: ["Fresh one"] });
  expect(refused.isError).toBe(true);
  const text = refused.content[0].text;
  expect(text).toContain("never in your list");
  expect(text).toContain("todo append");
  expect(text).not.toMatch(/drop (them )?first/i);

  expect((await app.call({ op: "append", items: [existingTitle] })).isError).toBeUndefined();
  const dropped = await app.call({ op: "drop", task: existingTitle });
  expect(dropped.isError, dropped.content[0]?.text).toBeUndefined();
  const init = await app.call({ op: "init", items: ["Fresh one"] });
  expect(init.isError, init.content[0]?.text).toBeUndefined();
  expect(await issueOf(existing)).toMatchObject({ status: "closed", closed_reason: "wontfix" });
  expect(await titles(parent)).toEqual([existingTitle, "Fresh one"].sort());
  expect((await issueOf(await childRef(parent, "Fresh one"))).status).toBe("open");
});

test("a task moved to another phase in omp is still refused by done on that phase while its issue is open", async () => {
  const app = host(); await app.event("session_start");
  const parent = await app.init(["Write parser", "Write docs"]);
  const child = await childRef(parent, "Write parser");
  const moved = await app.call({ op: "init", list: [{ phase: "Later", items: ["Write parser", "Write docs"] }] });
  expect(moved.isError, moved.content[0]?.text).toBeUndefined();
  expect(app.list().map(p => p.name)).toEqual(["Later"]);
  const refused = await app.call({ op: "done", phase: "Later" });
  expect(refused.isError).toBe(true);
  expect(refused.content[0].text).toContain(`is open in Kata as ${child}`);
  expect(app.list()[0]!.tasks.every(t => t.status !== "completed")).toBe(true);
  expect((await issueOf(child)).status).toBe("open");
});

test("/todo ref with a bare short id makes that issue the plan parent", async () => {
  const parentShort = await issue("Explicit parent");
  const parent = refOf(parentShort);
  const app = host(); await app.event("session_start");
  const handled = await app.event("input", { text: `/todo ref ${parentShort}`, source: "interactive" });
  expect(handled).toMatchObject({ handled: true });
  expect(app.notices.at(-1)![0]).toContain("is now this plan's parent");
  const init = await app.call({ op: "init", items: ["Fresh one"] });
  expect(init.isError, init.content[0].text).toBeUndefined();
  expect(await titles(parent)).toEqual(["Fresh one"]);
});

test("/todo ref while KATA_REF names another issue is refused and the plan stays under KATA_REF", async () => {
  const fixed = refOf(await issue("Fixed parent")), other = refOf(await issue("Other parent"));
  process.env.KATA_REF = fixed;
  const app = host(); await app.event("session_start");
  await app.event("input", { text: `/todo ref ${other}`, source: "interactive" });
  expect(app.notices.at(-1)![0]).toContain("KATA_REF is set to");
  expect(app.notices.at(-1)![0]).toContain("is not used");
  const init = await app.call({ op: "init", items: ["Fresh one"] });
  expect(init.isError, init.content[0].text).toBeUndefined();
  expect(await titles(fixed)).toEqual(["Fresh one"]);
  expect(await titles(other)).toEqual([]);
});

test("/todo ref when the plan already has another parent says nothing changed, and the plan keeps its parent", async () => {
  const other = refOf(await issue("Other parent"));
  const app = host(); await app.event("session_start");
  const parent = await app.init(["Write parser"]);
  await app.event("input", { text: `/todo ref ${other}`, source: "interactive" });
  const answer = String(app.notices.at(-1)![0]);
  expect(answer).toContain(`This plan's parent is ${parent}`);
  expect(answer).toContain("not changed");
  expect(await titles(other)).toEqual([]);
  expect((await app.call({ op: "append", items: ["Write docs"] })).isError).toBeUndefined();
  expect(await titles(parent)).toEqual(["Write docs", "Write parser"]);
  expect(await titles(other)).toEqual([]);
});

test("the lead's done on a task delegated to a subagent is refused: its subagent holds it", async () => {
  const app = host(); await app.event("session_start");
  const parent = await app.init(["Delegated work", "Own work"]);
  const child = await childRef(parent, "Delegated work");
  await app.event("tool_call", { toolName: "task", toolCallId: "delegate-guard", input: { task: 'Complete "Delegated work"' } });
  await app.emit("task:subagent:lifecycle", { id: "delegate-guard", status: "started", sessionFile: `${scratch}/delegate-guard.jsonl`, parentToolCallId: "delegate-guard", index: 0 });
  const before = app.list();
  const refused = await app.call({ op: "done", task: "Delegated work" });
  expect(refused.isError).toBe(true);
  expect(refused.content[0].text).toContain("its subagent holds it");
  expect(refused.content[0].text).toContain(child);
  expect(app.list()).toEqual(before);
  expect((await issueOf(child)).status).toBe("open");
});

// The lead's list with `title` taken out, or marked dropped, as a person's /todo edit leaves it.
const editedOut = (app: ReturnType<typeof host>, title: string, how: "delete" | "drop") => app.list().map(phase => ({ ...phase, tasks: how === "delete" ? phase.tasks.filter(t => t.content !== title) : phase.tasks.map(t => t.content === title ? { ...t, status: "abandoned" as const } : t) }));
const delegate = async (app: ReturnType<typeof host>, id: string, title: string) => {
  await app.event("tool_call", { toolName: "task", toolCallId: id, input: { task: `Complete "${title}"` } });
  await app.emit("task:subagent:lifecycle", { id, status: "started", sessionFile: `${scratch}/${id}.jsonl`, parentToolCallId: id, index: 0 });
};
const heldLines = (text: string) => kataLines(text).split("\n").filter(line => line.includes("stays open in Kata"));

for (const how of ["delete", "drop"] as const) test(`a person's ${how} of an item a subagent works leaves it open and tells the lead once how to drop it`, async () => {
  const app = host(); await app.event("session_start");
  const parent = await app.init(["Delegated work", "Own work", "Other work"]);
  const child = await childRef(parent, "Delegated work");
  await delegate(app, `held-${how}`, "Delegated work");
  await app.edit(editedOut(app, "Delegated work", how));
  const [line, ...rest] = heldLines(textOf(await app.call({ op: "view" })));
  expect(rest).toEqual([]);
  expect(line).toContain(child);
  expect(line).toContain("subagent");
  expect(line).toContain(how === "delete" ? "add it to the list again, then drop it" : "remove it from the list");
  expect((await issueOf(child)).status).toBe("open");
  await app.edit(editedOut(app, "Other work", "drop"));
  expect(heldLines(textOf(await app.call({ op: "view" })))).toEqual([]);
});

test("a person's delete of a ticket item a subagent works tells the lead the ticket stays open", async () => {
  const app = host(); await app.event("session_start");
  const ticket = await issue("Delegated ticket");
  const title = `v2test#${ticket}: delegated step`;
  await app.init([title, "Own work"]);
  await delegate(app, "held-ticket", title);
  await app.edit(editedOut(app, title, "delete"));
  const lines = heldLines(textOf(await app.call({ op: "view" })));
  expect(lines).toHaveLength(1);
  expect(lines[0]).toContain(`v2test#${ticket}`);
  expect((await show(ticket)).issue.status).toBe("open");
});

test("a person's delete of an item another actor owns tells the lead who owns it", async () => {
  const app = host(); await app.event("session_start");
  const parent = await app.init(["Taken by bob", "Own work"]);
  const child = await childRef(parent, "Taken by bob");
  await kata(["assign", child, "bob", "--json"]);
  await app.edit(editedOut(app, "Taken by bob", "delete"));
  const lines = heldLines(textOf(await app.call({ op: "view" })));
  expect(lines).toHaveLength(1);
  expect(lines[0]).toContain(child);
  expect(lines[0]).toContain("bob owns it");
  expect((await issueOf(child)).status).toBe("open");
});

test("a person's delete of an item another session holds tells the lead, and again after the item was listed once more", async () => {
  const app = host(); await app.event("session_start");
  const parent = await app.init(["Held elsewhere", "Own work"]);
  const child = await childRef(parent, "Held elsewhere");
  await kata(["meta", "set", child, "todo.session", "another-session", "--json"]);
  const listed = app.list();
  for (const round of [1, 2]) {
    await app.edit(editedOut(app, "Held elsewhere", "delete"));
    const lines = heldLines(textOf(await app.call({ op: "view" })));
    expect(lines, `delete ${round}`).toHaveLength(1);
    expect(lines[0]).toContain(child);
    expect(lines[0]).toContain("another session holds it");
    await app.edit(listed);
  }
  expect((await issueOf(child)).status).toBe("open");
});

test("a person's delete of an item that waits on a pull request and another actor owns tells the lead it stays open", async () => {
  const app = host(); await app.event("session_start");
  const parent = await app.init(["Parked for bob", "Own work"]);
  const child = await childRef(parent, "Parked for bob");
  await kata(["meta", "set", child, "work.pr_url", PR, "--json"]);
  expect((await app.call({ op: "done", task: "Parked for bob" })).isError).toBeUndefined();
  await kata(["assign", child, "bob", "--json"]);
  await app.edit(editedOut(app, "Parked for bob", "delete"));
  const said = kataLines(textOf(await app.call({ op: "view" })));
  expect(said).toContain("stay open in Kata");
  expect(said).toContain(child);
  expect((await issueOf(child)).status).toBe("open");
});

test("/todo takeover with todo.backend native is not handled by the plugin", async () => {
  const app = host(); await app.event("session_start");
  await app.init(["Write parser"]);
  await app.backend("native");
  const result = await app.event("input", { text: "/todo takeover Write parser", source: "interactive" });
  expect(result?.handled).toBeUndefined();
  // The same command is the plugin's with the Kata backend: without this, an unrecognised command would pass too.
  await app.backend("kata");
  expect((await app.event("input", { text: "/todo takeover Write parser", source: "interactive" }))?.handled).toBe(true);
});

for (const binding of bindings) test(`an init with no op and only items, sent while omp's list is empty, is refused when it leaves out an open task from ${binding}`, async () => {
  const parent = refOf(await issue("Explicit parent"));
  const existing = refOf(await planTask("Existing work", parent));
  const app = await startUnder(parent, binding);
  const refused = await app.call({ items: ["Fresh one"] });
  expect(refused.isError).toBe(true);
  expect(refused.content[0].text).toContain("leaves out tasks that are open in Kata");
  expect(app.list()).toEqual([]);
  expect((await issueOf(existing)).status).toBe("open");
  expect(await titles(parent)).toEqual([(await issueOf(existing)).title]);
});

test("after every task is removed, leaving empty phases, a call with only items and no op is not an init for `apply`", async () => {
  const parent = refOf(await issue("Explicit parent"));
  const existing = refOf(await planTask("Existing work", parent));
  const app = host(); await app.event("session_start");
  await app.event("input", { text: `/todo ref ${parent}`, source: "interactive" });
  expect((await app.call({ op: "append", items: ["Fresh one", "Fresh two"] })).isError).toBeUndefined();
  for (const task of ["Fresh one", "Fresh two"]) expect((await app.call({ op: "rm", task })).isError, task).toBeUndefined();
  expect(app.list().length).toBeGreaterThan(0);
  expect(app.list().every(p => p.tasks.length === 0)).toBe(true);
  const result = await app.call({ items: ["Fresh three"] });
  // omp's own schema error: no op can be inferred while its list has phases. The init refusal would name the open task instead.
  expect(result.isError).toBe(true);
  expect(result.content[0].text).toContain("op must be present");
  expect(result.content[0].text).not.toContain("leaves out");
  expect(await titles(parent)).not.toContain("Fresh three");
  expect((await issueOf(existing)).status).toBe("open");
});

const closedTicketItem = async () => {
  const closed = await issue("Closed work");
  await kata(["close", refOf(closed), "--done", "--message", message, "--test", "closed-item-fixture", "--json"]);
  return { closed, item: `${refOf(closed)}: more work` };
};

// The warning the mirror gives when Kata refuses a change, and the Kata calls that named a ticket.
const refusalsOf = (app: { notices: any[][] }) => app.notices.filter(n => /Kata refused the latest change/.test(String(n[0])));
const namingOf = (app: { calls: string[][] }, text: string) => app.calls.filter(c => c.some(arg => arg.includes(text))).length;
const refuse = (stderr: string) => ({ code: 1, stdout: "", stderr });

test("a ticket item naming a closed ticket, appended to a plan, warns once, and two unrelated list changes neither warn again nor retry it", async () => {
  const { closed, item } = await closedTicketItem();
  const app = host(); await app.event("session_start");
  await app.init(["Plain start"]);
  expect(refusalsOf(app)).toHaveLength(0);
  expect((await app.call({ op: "append", items: [item] })).isError).toBeUndefined();
  expect(refusalsOf(app)).toHaveLength(1);
  const attempts = namingOf(app, closed);
  expect(attempts).toBeGreaterThan(0);
  expect((await app.call({ op: "append", items: ["Plain one"] })).isError).toBeUndefined();
  expect((await app.call({ op: "append", items: ["Plain two"] })).isError).toBeUndefined();
  expect(refusalsOf(app)).toHaveLength(1);
  expect(namingOf(app, closed)).toBe(attempts);
});

test("two tasks refused with the same message in one pass are named by one notice, worded for a step", async () => {
  let refusing = false;
  const app = host({ before: (args: string[]) => refusing && args[0] === "create" ? refuse("create refused by the test") : undefined });
  await app.event("session_start");
  await app.init(["Plain start"]);
  refusing = true;
  expect((await app.call({ op: "append", items: ["Plain one", "Plain two"] })).isError).toBeUndefined();
  const notices = refusalsOf(app).map(n => String(n[0]));
  expect(notices).toHaveLength(1);
  expect(notices[0]).toContain("create refused by the test");
  expect(notices[0]).toContain('"Plain one", "Plain two" stay in');
  expect(notices[0]).toContain("sent to Kata again with the next change to the list");
});

test("a refused change of a task that has its issue is sent again only when that task changes", async () => {
  let refusing = false;
  const app = host({ before: (args: string[]) => refusing && args[0] === "claim" ? refuse("claim refused by the test") : undefined });
  await app.event("session_start");
  const parent = await app.init(["Running first", "Plain start"]);
  // A task of an older plan has no owner, so its start claims it.
  await kata(["unassign", (await show(parent)).children.find((c: any) => c.title === "Plain start").short_id, "--json"]);
  refusing = true;
  expect((await app.call({ op: "start", task: "Plain start" })).isError).toBeUndefined();
  const notices = refusalsOf(app).map(n => String(n[0]));
  expect(notices).toHaveLength(1);
  expect(notices[0]).toContain("claim refused by the test");
  expect(notices[0]).toContain("only when that task changes");
});

test("a ticket item whose removal Kata refuses is worded for both failure points: part of the removal refused, the ticket open, its status possibly unchanged", async () => {
  const ticket = await issue("Open work");
  const item = `${refOf(ticket)}: more work`;
  let refusing = false;
  const app = host({ before: (args: string[]) => refusing && args[0] === "comment" ? refuse("comment refused by the test") : undefined });
  await app.event("session_start");
  await app.init(["Plain start", item]);
  refusing = true;
  expect((await app.call({ op: "rm", task: item })).isError).toBeUndefined();
  const notices = refusalsOf(app).map(n => String(n[0]));
  expect(notices).toHaveLength(1);
  expect(notices[0]).toContain("comment refused by the test");
  expect(notices[0]).toContain("is a ticket item");
  expect(notices[0]).toContain("the ticket stays open");
  expect(notices[0]).toContain("refused part of removing");
  expect(notices[0]).toContain("may still show it");
  expect((await issueOf(refOf(ticket))).status).toBe("open");
});

test("a started ticket item whose status reset Kata refuses is worded the same, and the ticket keeps its working status", async () => {
  const ticket = await issue("Started work");
  const item = `${refOf(ticket)}: more work`;
  let refusing = false;
  const app = host({ before: (args: string[]) => refusing && args[0] === "meta" ? refuse("meta refused by the test") : undefined });
  await app.event("session_start");
  await app.init(["Plain start", item]);
  expect((await app.call({ op: "start", task: item })).isError).toBeUndefined();
  expect((await issueOf(refOf(ticket))).metadata?.["todo.status"]).toBe("in_progress");
  refusing = true;
  expect((await app.call({ op: "rm", task: item })).isError).toBeUndefined();
  // The refused meta write also names the plain task in the same pass; the ticket item has its own notice.
  const notices = refusalsOf(app).map(n => String(n[0])).filter(n => n.includes(`"${item}"`));
  expect(notices).toHaveLength(1);
  expect(notices[0]).toContain("meta refused by the test");
  expect(notices[0]).toContain("is a ticket item");
  expect(notices[0]).toContain("may still show it");
  expect((await issueOf(refOf(ticket))).status).toBe("open");
  expect((await issueOf(refOf(ticket))).metadata?.["todo.status"]).toBe("in_progress");
});

test("a ticket item naming a closed ticket, in the init that starts the plan, warns once, creates no issue for it, and later changes retry it without warning again", async () => {
  const { closed, item } = await closedTicketItem();
  const app = host(); await app.event("session_start");
  const before = await total();
  expect((await app.call({ op: "init", items: [item] })).isError).toBeUndefined();
  expect(refusalsOf(app)).toHaveLength(1);
  const attempts = namingOf(app, closed);
  expect((await app.call({ op: "append", items: ["Plain one"] })).isError).toBeUndefined();
  expect((await app.call({ op: "append", items: ["Plain two"] })).isError).toBeUndefined();
  expect(refusalsOf(app)).toHaveLength(1);
  expect(namingOf(app, closed)).toBeGreaterThan(attempts);
  expect(app.calls.filter(c => c[0] === "create" && c.some(arg => arg.includes("more work")))).toEqual([]);
  const [parent] = await sessionParents(app.sid);
  expect(await titles(parent.qualified_id)).toEqual(["Plain one", "Plain two"]);
  expect(await total()).toBe(before + 3);
});

test("a first mirror whose parent setup is refused without an outage leaves no parent, and /todo ref makes every open item of omp's list its child", async () => {
  let refused = true;
  const app = host({ before: (args: string[]) => refused && args[0] === "meta" && args[3] === OMP_KEYS.auto ? (refused = false, refuse("marker refused by the test")) : undefined });
  await app.event("session_start");
  const explicit = refOf(await issue("Explicit parent"));
  expect((await app.call({ op: "init", items: ["Write parser", "Write docs"] })).isError).toBeUndefined();
  expect(refusalsOf(app)).toHaveLength(1);
  expect(refused).toBe(false);
  await app.event("input", { text: `/todo ref ${explicit}`, source: "interactive" });
  expect((await app.call({ op: "append", items: ["Write tests"] })).isError).toBeUndefined();
  expect(await titles(explicit)).toEqual(["Write docs", "Write parser", "Write tests"]);
});

test("a first mirror whose parent setup is refused without an outage is retried by the next change once the refusal lifts, and every open item becomes a child of the parent", async () => {
  let refused = true;
  const app = host({ before: (args: string[]) => refused && args[0] === "meta" && args[3] === OMP_KEYS.auto ? refuse("marker refused by the test") : undefined });
  await app.event("session_start");
  expect((await app.call({ op: "init", items: ["Write parser", "Write docs"] })).isError).toBeUndefined();
  expect(refusalsOf(app)).toHaveLength(1);
  refused = false;
  expect((await app.call({ op: "append", items: ["Write tests"] })).isError).toBeUndefined();
  const [parent] = await sessionParents(app.sid);
  expect(await titles(parent.qualified_id)).toEqual(["Write docs", "Write parser", "Write tests"]);
});

test("a refusal warns once, a later clean change goes through, and the same refusal then warns again", async () => {
  const app = host({ before: (args: string[]) => args[0] === "create" && args.some(a => a.includes("Refused")) ? refuse("create refused by the test") : undefined });
  await app.event("session_start");
  await app.init(["Plain start"]);
  expect((await app.call({ op: "append", items: ["Refused one"] })).isError).toBeUndefined();
  expect(refusalsOf(app)).toHaveLength(1);
  expect((await app.call({ op: "append", items: ["Plain one"] })).isError).toBeUndefined();
  expect(refusalsOf(app)).toHaveLength(1);
  expect((await app.call({ op: "append", items: ["Refused two"] })).isError).toBeUndefined();
  expect(refusalsOf(app)).toHaveLength(2);
});

test("two different refusals in one mirror pass are each warned once, a later change that repeats both warns neither, and the step notice names its task", async () => {
  const one = await closedTicketItem();
  const two = await closedTicketItem();
  const app = host(); await app.event("session_start");
  await app.init(["Plain start"]);
  expect((await app.call({ op: "append", items: [one.item, two.item] })).isError).toBeUndefined();
  const warned = refusalsOf(app);
  expect(warned).toHaveLength(2);
  expect(warned.filter(n => String(n[0]).includes(`"${one.item}"`))).toHaveLength(1);
  expect(warned.filter(n => String(n[0]).includes(`"${two.item}"`))).toHaveLength(1);
  const attempts = namingOf(app, one.closed) + namingOf(app, two.closed);
  expect((await app.call({ op: "start", task: one.item })).isError).toBeUndefined();
  expect((await app.call({ op: "start", task: two.item })).isError).toBeUndefined();
  expect(namingOf(app, one.closed) + namingOf(app, two.closed)).toBeGreaterThan(attempts);
  expect(refusalsOf(app)).toHaveLength(2);
});

test("a drop that omp committed, then an init without that task while the drop's replace is still queued, is accepted", quick(async () => {
  const app = host(); await app.event("session_start");
  const parent = await app.init(["Write parser", "Write docs"]);
  const docs = await childRef(parent, "Write docs");
  const release = app.holdReplace();
  expect((await app.call({ op: "drop", task: "Write docs" })).isError).toBeUndefined();
  const init = await app.call({ op: "init", items: ["Write parser"] });
  expect(init.isError, init.content[0]?.text).toBeUndefined();
  release(); await app.settled();
  expect(app.mirrorFailures()).toEqual([]);
  expect(await issueOf(docs)).toMatchObject({ status: "closed", closed_reason: "wontfix" });
}));

test("an append omp committed, then done on that task while the append's replace is still queued, is refused naming the task's open issue", quick(async () => {
  const app = host(); await app.event("session_start");
  const parent = await app.init(["Write parser"]);
  const release = app.holdReplace();
  expect((await app.call({ op: "append", phase: "Tasks", items: ["Write docs"] })).isError).toBeUndefined();
  const refused = await app.call({ op: "done", task: "Write docs" });
  expect(refused.isError).toBe(true);
  expect(refused.details.uncommitted).toBe("refused");
  expect(refused.content[0].text).toContain(`"Write docs" is open in Kata as`);
  release(); await app.settled();
  const docs = await childRef(parent, "Write docs");
  expect((await issueOf(docs)).status).toBe("open");
}));

test("a done naming a text that sits in two phases checks the first copy, as omp does", async () => {
  const app = host(); await app.event("session_start");
  const parent = await app.init(["Write parser"]);
  const child = await childRef(parent, "Write parser");
  await app.edit([{ name: "A", tasks: [{ content: "Write parser", status: "pending" }] }, { name: "B", tasks: [{ content: "Write parser", status: "pending" }] }]);
  const refused = await app.call({ op: "done", task: "Write parser" });
  expect(refused.isError).toBe(true);
  expect(refused.content[0].text).toContain(`"Write parser" is open in Kata as ${child}`);
});

test("a refusal Kata gives while apply catches the mirror up with omp's committed list reaches the user once, and the next change retries it", quick(async () => {
  let refusing = true;
  const app = host({ before: (args: string[]) => refusing && args[0] === "create" && args.some(a => a.includes("Plain one")) ? refuse("create refused by the test") : undefined });
  await app.event("session_start");
  const parent = await app.init(["Plain start"]);
  const release = app.holdReplace();
  expect((await app.call({ op: "append", items: ["Plain one"] })).isError).toBeUndefined();
  // A start is checked, so apply mirrors the held append first and meets the refusal; the call itself goes through.
  expect((await app.call({ op: "start", task: "Plain start" })).isError).toBeUndefined();
  const notices = refusalsOf(app).map(n => String(n[0]));
  expect(notices).toHaveLength(1);
  expect(notices[0]).toContain("create refused by the test");
  expect(notices[0]).toContain('"Plain one"');
  release(); await app.settled();
  expect(refusalsOf(app)).toHaveLength(1);
  refusing = false;
  // A refused step is sent again with the next list, also when that step did not change.
  expect((await app.call({ op: "start", task: "Plain one" })).isError).toBeUndefined();
  expect(await titles(parent)).toEqual(["Plain one", "Plain start"]);
  expect(refusalsOf(app)).toHaveLength(1);
}));

const phaseOf = (...tasks: string[]) => [{ name: "Tasks", tasks: tasks.map(content => ({ content, status: "pending" })) }];

test("a newer list that reaches the plugin while apply's catch-up waits in the queue is the one Kata holds in the end", async () => {
  const hold = holdNext(args => args[0] === "create" && args.some(a => a.includes("Write docs")));
  const { app, event, replace } = rawOmpHost(`v2-newer-${unique()}`, { run: (args, opts) => run(args, opts.cwd, opts.timeout, undefined, opts.input), cwd, before: hold.before });
  await event("session_start");
  await replace(phaseOf("Write parser"));
  const parent = (await kata(["list", "--all", "--status", "all", "--json"])).issues.find((i: any) => i.title === "Write parser" && i.parent).parent.qualified_id;
  // A replace is running in Kata (held), and apply's catch-up of omp's committed list queues behind it, Kata lacking the notes task.
  hold.arm();
  const running = replace(phaseOf("Write parser", "Write docs"));
  await hold.entered;
  const started = phaseOf("Write parser", "Write docs", "Write notes");
  started[0]!.tasks[2]!.status = "in_progress";
  const apply = app.todoBackend.apply({ op: "start", previous: phaseOf("Write parser", "Write docs", "Write notes"), next: started }, app.ctx);
  // A list newer than the one apply was asked about is sent: its replace queues behind apply's job and must still land.
  const newer = replace(phaseOf("Write parser", "Write docs", "Write notes", "Write release"));
  hold.release();
  await Promise.all([running, apply, newer]);
  expect(await titles(parent)).toEqual(["Write docs", "Write notes", "Write parser", "Write release"]);
});

test("an outage during apply's catch-up is reported once, and the next replace applies the steps that failed", quick(async () => {
  let unreachable = false;
  const app = host({ before: (args: string[]) => unreachable && args[0] === "create" ? down() : undefined });
  await app.event("session_start");
  const parent = await app.init(["Write parser"]);
  const release = app.holdReplace();
  expect((await app.call({ op: "append", items: ["Write docs"] })).isError).toBeUndefined();
  unreachable = true;
  // apply's catch-up mirrors the held list and meets the outage; the call itself goes through. An append is never checked, so the call is a start.
  expect((await app.call({ op: "start", task: "Write docs" })).isError).toBeUndefined();
  expect(app.mirrorFailures().map(args => String(args[0]))).toEqual([expect.stringContaining("Kata did not take the latest change")]);
  unreachable = false;
  release(); await app.settled();
  expect(await titles(parent)).toEqual(["Write docs", "Write parser"]);
}));

test("when Kata does not answer within apply's bound the call is accepted unchecked, inside omp's limit, and nothing is left uncommitted", quick(async () => {
  const hold = holdKata();
  let stalled = false;
  const app = host({ before: (args: string[], opts: any) => stalled ? hold.before(args, opts) : undefined });
  await app.event("session_start");
  const parent = await app.init(["Write parser"]);
  await childRef(parent, "Write parser");
  // The call's own replace queues behind the stalled Kata job, so the harness must not wait for it.
  const resume = app.holdReplace();
  stalled = true;
  const call = app.call({ op: "done", task: "Write parser" });
  expect(await finishes(call, 300)).toBe(false);
  expect(await finishes(call, 15_000)).toBe(true);
  const done = await call;
  // The open child would have refused this done; with Kata unanswering it goes through once the wait for it ran out.
  expect(done.isError, done.content[0].text).toBeUndefined();
  expect(app.list()[0]!.tasks[0]!.status).toBe("completed");
  stalled = false; hold.release(); resume(); await app.settled();
}), 30_000);

test("on an omp older than 19.3.0 the plugin says once per session that it cannot refuse todo calls; on 19.3.0 it says nothing", async () => {
  const old = host({ ompVersion: "19.2.1", sid: `v2-old-${unique()}` });
  await old.event("session_start");
  await old.event("before_agent_start", { systemPrompt: [] });
  const told = old.notices.filter(n => /cannot refuse your todo calls/.test(String(n[0])));
  expect(told).toHaveLength(1);
  expect(String(told[0]![0])).toContain("19.2.1");
  expect(String(told[0]![0])).toContain("19.3.0");
  const current = host(); await current.event("session_start");
  await current.event("before_agent_start", { systemPrompt: [] });
  expect(current.notices.filter(n => /cannot refuse/.test(String(n[0])))).toEqual([]);
});

test("omp shows one startup notice with the fix when Kata cannot run, is too old or is unreachable, and says nothing when Kata answers", async () => {
  const missing = () => { throw Object.assign(new Error("spawn kata ENOENT"), { code: "ENOENT" }); };
  const tooOld = (args: string[]) => args[0] === "version" ? { code: 0, stdout: '{"kata_api_version":1,"version":"0.23.9"}', stderr: "" } : undefined;
  const warned = (app: { notices: any[][] }) => app.notices.filter(n => n[1] === "warning").map(n => String(n[0]));
  for (const [before, expected, fix] of [[missing, /cannot be started/, "KATA_OMP_EXECUTABLE"], [tooOld, new RegExp(`below the minimum ${MINIMUM_VERSION.replace(/\./g, "\\.")}`), "Upgrade Kata"], [down, /Kata is unreachable/, "kata doctor"]] as const) {
    const app = host({ before, sid: `v2-notice-${unique()}` });
    await app.event("session_start");
    await eventually(async () => warned(app).length, 1);
    expect(warned(app)[0]).toMatch(expected);
    expect(warned(app)[0]).toContain(fix);
    expect(warned(app)[0]).toEndWith("/kata status for more.");
  }
  const healthy = host({ sid: `v2-notice-${unique()}` });
  await healthy.event("session_start");
  await healthy.event("before_agent_start", { systemPrompt: [] });
  expect(warned(healthy)).toEqual([]);
});

test("an old omp's notice is still shown when Kata is healthy, and beside a Kata problem", async () => {
  const old = host({ ompVersion: "19.2.1", before: down, sid: `v2-old-down-${unique()}` });
  await old.event("session_start");
  await old.event("before_agent_start", { systemPrompt: [] });
  await eventually(async () => old.notices.some(n => /Kata is unreachable/.test(String(n[0]))), true);
  expect(old.notices.filter(n => /cannot refuse your todo calls/.test(String(n[0])))).toHaveLength(1);
});

const textOf = (result: { content: { text: string }[] }) => result.content.map(c => c.text).join("\n");
// The Kata lines of a result: the plan section it carries names every task's ref.
const kataLines = (text: string) => text.split("\n").filter(line => line.startsWith("Kata:")).join("\n");

test("a drop and an rm of plan tasks end the result with a line naming each closed issue and its reopen command", async () => {
  const app = host(); await app.event("session_start");
  const parent = await app.init(["Write parser", "Write docs", "Write tests"]);
  const docs = await childRef(parent, "Write docs"), tests = await childRef(parent, "Write tests");
  const dropped = textOf(await app.call({ op: "drop", task: "Write docs" }));
  expect(dropped).toContain(`closed ${docs}`);
  expect(dropped).toContain(`kata reopen ${docs}`);
  expect(kataLines(dropped)).not.toContain(tests);
  const removed = textOf(await app.call({ op: "rm", task: "Write tests" }));
  expect(removed).toContain(`closed ${tests}`);
  expect(removed).toContain(`kata reopen ${tests}`);
  expect(kataLines(removed)).not.toContain(docs);
  expect(await issueOf(docs)).toMatchObject({ status: "closed", closed_reason: "wontfix" });
  expect(await issueOf(tests)).toMatchObject({ status: "closed", closed_reason: "wontfix" });
  expect(textOf(await app.call({ op: "view" }))).not.toContain("Kata:");
});

test("a drop whose replace is still queued names the close from the result itself", async () => {
  const app = host(); await app.event("session_start");
  const parent = await app.init(["Write parser", "Write docs"]);
  const docs = await childRef(parent, "Write docs");
  const release = app.holdReplace();
  const dropped = textOf(await app.call({ op: "drop", task: "Write docs" }));
  expect(dropped).toContain(`closed ${docs}`);
  expect(dropped).toContain(`kata reopen ${docs}`);
  release(); await app.settled();
  expect(app.mirrorFailures()).toEqual([]);
});

test("a drop and an rm of ticket items say the ticket stays open, and name no close", async () => {
  const app = host(); await app.event("session_start");
  const a = await issue("Ticket A");
  await app.call({ op: "init", items: [`v2test#${a}: first step`, `v2test#${a}: second step`] });
  const dropped = textOf(await app.call({ op: "drop", task: `v2test#${a}: first step` }));
  expect(dropped).toContain(`("v2test#${a}: first step") stays open`);
  expect(dropped).not.toContain("wontfix");
  const removed = textOf(await app.call({ op: "rm", task: `v2test#${a}: second step` }));
  expect(removed).toContain(`("v2test#${a}: second step") stays open`);
  expect((await show(a)).issue.status).toBe("open");
});

test("a drop Kata refuses says the close failed and how to do it by hand, rather than claiming it", async () => {
  let refusing = false;
  const app = host({ before: (args: string[]) => refusing && args[0] === "close" ? refuse("close refused by the test") : undefined });
  await app.event("session_start");
  const parent = await app.init(["Write parser", "Write docs"]);
  const docs = await childRef(parent, "Write docs");
  refusing = true;
  const dropped = textOf(await app.call({ op: "drop", task: "Write docs" }));
  expect(dropped).not.toContain(`Kata: closed ${docs}`);
  expect(dropped).toContain(`closing ${docs} ("Write docs") as wontfix failed`);
  expect(dropped).toContain("close refused by the test");
  expect(dropped).toContain(`kata close ${docs} --wontfix`);
  expect((await issueOf(docs)).status).toBe("open");
});

test("the todo call that closes the last open task under an automatic parent says the plugin closes the parent, and only that call", async () => {
  const app = host(); await app.event("session_start");
  const parent = await app.init(["Write parser", "Write docs"]);
  await app.close("Write parser");
  const first = textOf(await app.call({ op: "done", task: "Write parser" }));
  expect(first).not.toContain("automatic");
  await app.close("Write docs");
  const last = textOf(await app.call({ op: "done", task: "Write docs" }));
  expect(last).toContain(`Parent ${parent} is automatic`);
  expect(last).toContain("parent_ready");
  expect(last).toContain("the plugin closes it itself");
  expect(textOf(await app.call({ op: "view" }))).not.toContain("automatic");
});

test("a drop that leaves no open task beside a finished one says the plugin has closed the parent", async () => {
  const app = host(); await app.event("session_start");
  const parent = await app.init(["Write parser", "Write docs"]);
  const child = await childRef(parent, "Write docs");
  await app.close("Write parser");
  await app.call({ op: "done", task: "Write parser" });
  const dropped = textOf(await app.call({ op: "drop", task: "Write docs" }));
  expect(dropped).toContain(`Kata: closed ${child}`);
  expect(dropped).toContain(`Parent ${parent} is automatic and the plugin has closed it`);
});

test("a drop of every task under an automatic parent does not say the plugin closes it: the audit leaves it for review", async () => {
  const app = host(); await app.event("session_start");
  const parent = await app.init(["Write parser"]);
  const child = await childRef(parent, "Write parser");
  const dropped = textOf(await app.call({ op: "drop", task: "Write parser" }));
  expect(dropped).toContain(`Kata: closed ${child}`);
  expect(dropped).not.toContain("automatic");
  expect(dropped).not.toContain("parent_ready");
});

test("the todo call that closes the last open task under an explicit parent does not claim the plugin closes it", async () => {
  const parent = refOf(await issue("Explicit parent"));
  const app = await startUnder(parent, "/todo ref");
  const init = await app.call({ op: "init", items: ["Write parser"] });
  expect(init.isError, init.content[0].text).toBeUndefined();
  await app.close("Write parser");
  const done = await app.call({ op: "done", task: "Write parser" });
  expect(done.isError, done.content[0].text).toBeUndefined();
  expect(textOf(done)).not.toContain("automatic");
  expect(textOf(done)).not.toContain("parent_ready");
});

const claimOutput = (app: Awaited<ReturnType<typeof startUnder>>, command: string) => app.event("tool_result", { toolName: "bash", input: { command, cwd }, content: [{ type: "text", text: "claimed" }], isError: false, details: { exitCode: 0 } });
const kept = (result: any) => (result?.content ?? []).map((part: any) => part.text).filter((text: string) => text.startsWith("Kata: claimed "));
const notices = (text: string) => text.split("\n").filter(line => line.startsWith("Kata: ") && line.includes("not the plan parent"));

test("a claim piped before the first init is not the parent: the init result names the automatic parent the plan uses", async () => {
  const claimed = refOf(await issue("Claimed work"));
  const app = host(); await app.event("session_start");
  await claimOutput(app, `kata claim ${claimed} --agent 2>&1 | head -2`);
  const init = await app.call({ op: "init", items: ["Write parser"] });
  expect(init.isError, init.content[0].text).toBeUndefined();
  const [line] = notices(textOf(init));
  expect(line).toContain(`${claimed} is not the plan parent`);
  const used = /which stays (\S+?):/.exec(line)![1];
  expect(line).toContain("`kata claim`");
  expect(line).toContain("only when it runs");
  expect(line).toContain(`\`${claimed}: <action>\``);
  expect(used).not.toBe(claimed);
  expect(await titles(used)).toEqual(["Write parser"]);
  expect(await titles(claimed)).toEqual([]);
  expect(line).not.toContain("again");
  expect(notices(textOf(await app.call({ op: "append", items: ["Write tests"] })))).toEqual([]);
});

test("a claim chained with a semicolon before the first init is told the same way, in the init result", async () => {
  const claimed = refOf(await issue("Chained claim"));
  const app = host(); await app.event("session_start");
  await claimOutput(app, `kata claim ${claimed} --agent; echo done`);
  const init = await app.call({ op: "init", items: ["Write parser"] });
  expect(init.isError, init.content[0].text).toBeUndefined();
  expect(notices(textOf(init))).toHaveLength(1);
  expect(await titles(claimed)).toEqual([]);
});

test("a claim made while KATA_REF fixes the parent leaves the plan under it, and the claim's own result names that parent, once", async () => {
  const parent = refOf(await issue("Explicit parent"));
  const other = refOf(await issue("Late claim"));
  process.env.KATA_REF = parent;
  const app = host(); await app.event("session_start");
  const init = await app.call({ op: "init", items: ["Write parser"] });
  expect(notices(textOf(init))).toEqual([]);
  const [line] = kept(await claimOutput(app, `kata claim ${other} --agent`));
  expect(line).toContain(`${other}, but KATA_REF fixes the plan parent to ${parent}`);
  const next = await app.call({ op: "append", items: ["Write docs"] });
  expect(notices(textOf(next))).toEqual([]);
  expect(await titles(parent)).toEqual(["Write docs", "Write parser"]);
  expect(await titles(other)).toEqual([]);
});

test("a claim made on its own before the first init becomes the parent and the todo result says nothing of it", async () => {
  const claimed = refOf(await issue("Claimed parent"));
  const app = host(); await app.event("session_start");
  await kata(["claim", claimed, "--json"]);
  await claimOutput(app, `kata claim ${claimed} --agent`);
  const init = await app.call({ op: "init", items: ["Write parser"] });
  expect(init.isError, init.content[0].text).toBeUndefined();
  expect(notices(textOf(init))).toEqual([]);
  expect(await titles(claimed)).toEqual(["Write parser"]);
});

test("a claim of a ticket the plan holds as an item, and of the plan's own parent, gets no notice", async () => {
  const ticket = await issue("Planned ticket");
  const app = host(); await app.event("session_start");
  const parent = await app.init([`v2test#${ticket}: first step`, "Write parser"]);
  await claimOutput(app, `kata claim v2test#${ticket} --agent 2>&1 | head -2`);
  await claimOutput(app, `kata claim ${parent} --agent 2>&1 | head -2`);
  expect(notices(textOf(await app.call({ op: "append", items: ["Write docs"] })))).toEqual([]);
});

test("a proven claim made after the plan has a parent leaves the plan under it, and the claim's own result names the parent kept with the fresh-session advice, once", async () => {
  const other = refOf(await issue("Late claim"));
  const app = host(); await app.event("session_start");
  const parent = await app.init(["Write parser"]);
  await kata(["claim", other, "--json"]);
  const [line] = kept(await claimOutput(app, `kata claim ${other} --agent`));
  expect(line).toContain(`Kata: claimed ${other}. This session still adds todo tasks under ${parent}: `);
  expect(line).toContain("is still open");
  expect(line).toContain(`claim ${other} again`);
  expect(notices(textOf(await app.call({ op: "append", items: ["Write docs"] })))).toEqual([]);
  expect(kept(await claimOutput(app, `kata claim ${other} --agent`))).toEqual([]);
  expect(await titles(parent)).toEqual(["Write docs", "Write parser"]);
  expect(await titles(other)).toEqual([]);
  expect(notices(textOf(await app.call({ op: "append", items: ["Write tests"] })))).toEqual([]);
});

test("the todo call that closes the last open task under an explicit parent does not say the plugin closes it", async () => {
  const claimed = refOf(await issue("Claimed parent"));
  const app = host(); await app.event("session_start");
  await kata(["claim", claimed, "--json"]);
  await claimOutput(app, `kata claim ${claimed} --agent`);
  const init = await app.call({ op: "init", items: ["Write parser"] });
  expect(init.isError, init.content[0].text).toBeUndefined();
  await app.close("Write parser");
  const done = textOf(await app.call({ op: "done", task: "Write parser" }));
  expect(done).not.toContain("automatic");
  expect(done).not.toContain("parent_ready");
});

test("a bare id claimed in a folder the plugin cannot follow is told as unknown, not qualified with the plan's project", async () => {
  const id = await issue("Claimed elsewhere");
  const app = host(); await app.event("session_start");
  await claimOutput(app, `cd "$elsewhere" && kata claim ${id} --agent`);
  const init = await app.call({ op: "init", items: ["Write parser"] });
  expect(init.isError, init.content[0].text).toBeUndefined();
  const [line] = notices(textOf(init));
  expect(line).toContain(`${id} is not the plan parent`);
  expect(line).toContain("did not know the folder");
  expect(line).not.toContain(`#${id}`);
  expect(line).not.toContain("add an item");
});

test("a delegate's drop and rm end its result with the line for each closed issue", async () => {
  const lead = host(); await lead.event("session_start");
  const parent = await lead.init(["Delegated plan task"]);
  const assigned = await childRef(parent, "Delegated plan task");
  const sessionFile = `${scratch}/delegate-drop.jsonl`;
  await lead.emit("task:subagent:lifecycle", { id: "delegate-drop", status: "started", sessionFile, description: "Delegated plan task" });
  const worker = host({ sessionFile, agent: { kind: "sub", id: "delegate-drop", parentId: lead.ctx.agent.id } });
  await worker.event("session_start");
  const init = await worker.call({ op: "init", items: ["Step one", "Step two", "Step three"] });
  expect(init.isError, init.content[0].text).toBeUndefined();
  const two = await childRef(assigned, "Step two"), three = await childRef(assigned, "Step three");
  const dropped = textOf(await worker.call({ op: "drop", task: "Step two" }));
  expect(dropped).toContain(`closed ${two}`);
  expect(dropped).toContain(`kata reopen ${two}`);
  const removed = textOf(await worker.call({ op: "rm", task: "Step three" }));
  expect(removed).toContain(`closed ${three}`);
  expect(removed).toContain(`kata reopen ${three}`);
  expect(removed).not.toContain(two);
  expect(await issueOf(three)).toMatchObject({ status: "closed", closed_reason: "wontfix" });
});

test("a close that landed before a later write failed is told as closed, not as failed", async () => {
  let refusing = false, refused = 0;
  const app = host({ before: (args: string[]) => refusing && args[0] === "meta" && args[3] === "todo.status" && args[4] === "abandoned" ? (refused++, refuse("status write refused by the test")) : undefined });
  await app.event("session_start");
  const parent = await app.init(["Write parser", "Write docs"]);
  const docs = await childRef(parent, "Write docs");
  refusing = true;
  const dropped = textOf(await app.call({ op: "drop", task: "Write docs" }));
  expect(dropped).toContain(`closed ${docs}`);
  expect(dropped).not.toContain("failed");
  expect((await issueOf(docs)).status).toBe("closed");
  expect(refused).toBeGreaterThan(0);
});

test("a drop while Kata is unreachable says the close will be retried, once", async () => {
  let unreachable = false;
  const app = host({ before: (args: string[]) => unreachable && args[0] === "close" ? down() : undefined });
  await app.event("session_start");
  const parent = await app.init(["Write parser", "Write docs"]);
  const docs = await childRef(parent, "Write docs");
  unreachable = true;
  const dropped = textOf(await app.call({ op: "drop", task: "Write docs" }));
  expect(dropped).toContain(`closing ${docs} ("Write docs") as wontfix did not go through`);
  expect(dropped).toContain("retries it on the next todo call");
  expect(dropped).not.toContain("Close it with");
  const next = textOf(await app.call({ op: "append", items: ["Write tests"] }));
  expect(next).not.toContain("did not go through yet");
  unreachable = false;
});

test("a drop whose close the throttle delays says Kata's limit holds it back", async () => {
  const { app, lift } = throttledClose();
  await app.event("session_start");
  const parent = await app.init(["Write parser", "Write docs"]);
  const docs = await childRef(parent, "Write docs");
  const dropped = textOf(await app.call({ op: "drop", task: "Write docs" }));
  expect(dropped).toContain(`closing ${docs} ("Write docs") as wontfix is delayed`);
  expect(dropped).toContain("close limit");
  // Ticked while its drop is only owed, it is not flagged as completed without proof.
  await app.call({ op: "done", task: "Write docs" });
  expect(await labelsOf(docs)).not.toContain("needs-review");
  // A delayed close is no refused change, and no task a later list left out.
  expect(refusalsOf(app)).toEqual([]);
  const replaced = await app.call({ op: "init", list: [{ phase: "Tasks", items: ["Write parser"] }] });
  expect(replaced.isError, textOf(replaced)).toBeUndefined();
  expect(refusalsOf(app)).toEqual([]);
  lift();
});

test("a drop whose close is still running past the wait says so", quick(async () => {
  const hold = holdKata();
  let stalled = false;
  const app = host({ before: (args: string[], opts: any) => stalled && args[0] === "close" ? hold.before(args, opts) : undefined });
  await app.event("session_start");
  const parent = await app.init(["Write parser", "Write docs"]);
  const docs = await childRef(parent, "Write docs");
  const resume = app.holdReplace();
  stalled = true;
  const dropped = textOf(await app.call({ op: "drop", task: "Write docs" }));
  expect(dropped).toContain(`closing ${docs} ("Write docs") as wontfix is still running`);
  stalled = false; hold.release(); resume(); await app.settled();
}), 30_000);

test("a task waiting on its PR review that the list drops is not reported as being closed", quick(async () => {
  const app = host(); await app.event("session_start");
  const parent = await app.init(["Write parser", "Write docs"]);
  const docs = await childRef(parent, "Write docs");
  for (const [key, value] of [["todo.status", "blocked"], ["work.attention", "needs-human"], ["work.pr_url", PR]]) await kata(["meta", "set", docs, key, value, "--json"]);
  // The mirror has not run when the result is made.
  const resume = app.holdReplace();
  const dropped = textOf(await app.call({ op: "rm", task: "Write docs" }));
  expect(dropped).not.toContain(`closing ${docs}`);
  resume(); await app.settled();
  expect((await issueOf(docs)).status).toBe("open");
}), 30_000);

test("a claim made after the plan has tasks is told as kept, not as a claim to read differently", async () => {
  const claimed = refOf(await issue("Late piped claim"));
  const app = host(); await app.event("session_start");
  const parent = await app.init(["Write parser"]);
  await claimOutput(app, `kata claim ${claimed} --agent 2>&1 | head -2`);
  const [line] = notices(textOf(await app.call({ op: "append", items: ["Write docs"] })));
  expect(line).toContain("once it has nothing open");
  expect(line).not.toContain("runs alone");
  expect(line).toContain(`which stays ${parent}:`);
});

test("a claim of an issue the same call adds as an item gets no line telling it to add itself", async () => {
  const ticket = refOf(await issue("Claimed then listed"));
  const app = host(); await app.event("session_start");
  await app.init(["Write parser"]);
  await kata(["claim", ticket, "--json"]);
  const told = kept(await claimOutput(app, `kata claim ${ticket} --agent`));
  expect(told).toHaveLength(1);
  const appended = await app.call({ op: "append", items: [`${ticket}: fix it`] });
  expect(appended.isError, appended.content[0].text).toBeUndefined();
  expect(notices(textOf(appended))).toEqual([]);
});

test("a claim on a plan whose tasks are all closed moves the plan, and the old parent keeps its tasks; a /todo ref after it is kept", async () => {
  const claimed = refOf(await issue("Claim after a finished plan")), named = refOf(await issue("Ref after a finished plan"));
  const app = host(); await app.event("session_start");
  const parent = await app.init(["Write parser"]);
  await app.close("Write parser");
  expect((await app.call({ op: "done", task: "Write parser" })).isError).toBeUndefined();
  await kata(["claim", claimed, "--json"]);
  const [line] = kept(await claimOutput(app, `kata claim ${claimed} --agent`));
  expect(line).toContain(`claimed ${claimed}`);
  expect(line).toContain(`go under ${claimed}`);
  const appended = await app.call({ op: "append", items: ["Write docs"] });
  expect(appended.isError, appended.content[0].text).toBeUndefined();
  expect(await titles(claimed)).toEqual(["Write docs"]);
  await app.event("input", { text: `/todo ref ${named}`, source: "interactive" });
  expect(await titles(named)).toEqual([]);
  expect(await titles(parent)).toEqual(["Write parser"]);
});

test("claiming two tickets in a row while a task is open moves nothing", async () => {
  const first = refOf(await issue("First of two")), second = refOf(await issue("Second of two"));
  const app = host(); await app.event("session_start");
  const parent = await app.init(["Write parser"]);
  for (const ref of [first, second]) {
    await kata(["claim", ref, "--json"]);
    expect(kept(await claimOutput(app, `kata claim ${ref} --agent`))[0]).toContain("is still open");
  }
  expect((await app.call({ op: "append", items: ["Write docs"] })).isError).toBeUndefined();
  expect(await titles(parent)).toEqual(["Write docs", "Write parser"]);
  expect(await titles(first)).toEqual([]);
  expect(await titles(second)).toEqual([]);
});

test("after a move, a step omp still lists finished is neither made again nor removed under the new parent", async () => {
  const claimed = refOf(await issue("Claim after a mirrored plan"));
  const app = host(); await app.event("session_start");
  const parent = await app.init(["Old step"]);
  await kata(["close", await childRef(parent, "Old step"), "--done", "--message", "Closed by the test so that the plan is finished before the claim.", "--test", "true", "--json"]);
  expect((await app.call({ op: "done", task: "Old step" })).isError).toBeUndefined();
  await kata(["claim", claimed, "--json"]);
  await claimOutput(app, `kata claim ${claimed} --agent`);
  expect((await app.call({ op: "append", items: ["New step"] })).isError).toBeUndefined();
  expect((await app.call({ op: "rm", task: "Old step" })).isError).toBeUndefined();
  expect(await titles(claimed)).toEqual(["New step"]);
  expect(await titles(parent)).toEqual(["Old step"]);
});

test("/todo ref retires an automatic parent that holds no tasks in Kata (its child create was refused)", async () => {
  const named = refOf(await issue("Named after a mission"));
  const app = host({ before: (args: string[]) => args[0] === "create" && args.includes("--parent") ? refuse("child create refused") : undefined });
  await app.event("session_start");
  const auto = await app.init(["Never created"]);
  await app.event("input", { text: `/todo ref ${named}`, source: "interactive" });
  await eventually(async () => (await issueOf(auto)).status, "closed");
  expect(await issueOf(auto)).toMatchObject({ status: "closed", closed_reason: "superseded" });
});

test("a claim made while the plan holds only ticket items is told as kept, with no parent issue yet, on the next result", async () => {
  const ticket = await issue("Plan ticket"), claimed = refOf(await issue("Claim beside tickets"));
  const app = host(); await app.event("session_start");
  await app.call({ op: "init", items: [`v2test#${ticket}: first step`] });
  await kata(["claim", claimed, "--json"]);
  await claimOutput(app, `kata claim ${claimed} --agent`);
  const [line] = notices(textOf(await app.call({ op: "append", items: [`v2test#${ticket}: second step`] })));
  expect(line).toContain(`${claimed} is not the plan parent`);
  expect(line).toContain("once it has nothing open");
  expect(line).toContain("The plan has no parent issue yet");
});

test("a claim after the only task was removed moves the plan: nothing is open", async () => {
  const claimed = refOf(await issue("Claim after rm"));
  const app = host(); await app.event("session_start");
  const parent = await app.init(["Write parser"]);
  await app.call({ op: "rm", task: "Write parser" });
  await kata(["claim", claimed, "--json"]);
  expect(kept(await claimOutput(app, `kata claim ${claimed} --agent`))[0]).toContain(`go under ${claimed}`);
  expect((await app.call({ op: "append", items: ["Write docs"] })).isError).toBeUndefined();
  expect(await titles(claimed)).toEqual(["Write docs"]);
  expect(await titles(parent)).not.toContain("Write docs");
});

test("a claim in a session that starts on its closed automatic parent becomes the new plan's parent", async () => {
  const claimed = refOf(await issue("Claim after a resume"));
  const app = host(); await app.event("session_start");
  const old = await app.init(["Write parser"]);
  expect((await app.done("Write parser")).isError).toBeUndefined();
  await app.event("session_stop");
  await eventually(async () => (await issueOf(old)).status, "closed");
  const resumed = host({ sid: app.sid, entries: JSON.parse(JSON.stringify(app.entries)) });
  await resumed.event("session_start");
  await kata(["claim", claimed, "--json"]);
  await claimOutput(resumed, `kata claim ${claimed} --agent`);
  const appended = await resumed.call({ op: "append", items: ["Write docs"] });
  expect(appended.isError, appended.content[0].text).toBeUndefined();
  expect(await titles(claimed)).toContain("Write docs");
  expect((await issueOf(old)).status).toBe("closed");
});

test("a refused claim before the first init is told on that init's result", async () => {
  const claimed = refOf(await issue("Claim Kata refuses to read"));
  const app = host({ before: (args: string[]) => args[0] === "show" && args.includes(claimed) ? refuse("show refused by the test") : undefined });
  await app.event("session_start");
  await claimOutput(app, `kata claim ${claimed} --agent`);
  const init = await app.call({ op: "init", items: ["Write parser"] });
  expect(init.isError, init.content[0].text).toBeUndefined();
  const [line] = notices(textOf(init));
  expect(line).toContain(`${claimed} is not the plan parent`);
  expect(line).toContain("could not adopt it");
});

test("a claim recorded on a ticket-only plan is told with the parent the next plain task makes", async () => {
  const ticket = await issue("Ticket then task"), claimed = refOf(await issue("Claim beside a ticket plan"));
  const app = host(); await app.event("session_start");
  await app.call({ op: "init", items: [`v2test#${ticket}: first step`] });
  await kata(["claim", claimed, "--json"]);
  await claimOutput(app, `kata claim ${claimed} --agent`);
  const appended = await app.call({ op: "append", items: ["Write docs"] });
  expect(appended.isError, appended.content[0].text).toBeUndefined();
  const [line] = notices(textOf(appended));
  expect(line).toMatch(/which stays v2test#\w+:/);
  expect(line).not.toContain("no parent issue");
});

test("a claim made before a first init that holds only ticket items is told on that init's result", async () => {
  const ticket = await issue("First ticket plan"), claimed = refOf(await issue("Piped claim before tickets"));
  const app = host(); await app.event("session_start");
  await claimOutput(app, `kata claim ${claimed} --agent 2>&1 | head -2`);
  const init = await app.call({ op: "init", items: [`v2test#${ticket}: first step`] });
  expect(init.isError, init.content[0].text).toBeUndefined();
  const [line] = notices(textOf(init));
  expect(line).toContain(`${claimed} is not the plan parent`);
});

test("after the plan's parent is deleted and its last task removed, /todo ref starts the next plan", async () => {
  const named = refOf(await issue("Parent after a deleted plan"));
  const app = host(); await app.event("session_start");
  const parent = await app.init(["Write parser"]);
  await kata(["delete", parent, "--force", "--confirm", `DELETE ${parent}`, "--json"]);
  await app.call({ op: "rm", task: "Write parser" });
  await app.event("input", { text: `/todo ref ${named}`, source: "interactive" });
  await app.call({ op: "append", items: ["Write docs"] });
  expect(await titles(named)).toContain("Write docs");
});

test("a task marked completed in omp's list while Kata stops answering after the flag comment landed warns about the review label alone, and the next change adds it", async () => {
  let unreachable = false;
  const app = host({ before: (args: string[]) => unreachable && args[0] === "label" ? down() : undefined });
  await app.event("session_start");
  const parent = await app.init(["Write parser", "Write docs"]);
  const child = await childRef(parent, "Write parser");
  const list = app.list();
  list[0]!.tasks[0]!.status = "completed";
  unreachable = true;
  await app.edit(list);
  expect(await commentsOf(child)).toHaveLength(1);
  expect(await labelsOf(child)).not.toContain("needs-review");
  const warnings = app.mirrorFailures().map(args => String(args[0]));
  expect(warnings).toHaveLength(1);
  expect(warnings[0]).toContain("needs-review");
  expect(warnings[0]).not.toContain("did not take the latest change");
  unreachable = false;
  list[0]!.tasks[1]!.status = "in_progress";
  await app.edit(list);
  expect(await labelsOf(child)).toContain("needs-review");
  expect(await commentsOf(child)).toHaveLength(1);
});

test("an item appended and started in omp's list while Kata stops answering after the append warns that it was added but not started, and the next change starts it", async () => {
  let unreachable = false;
  const app = host({ before: (args: string[]) => unreachable && args.includes("todo.status") && args.some(a => a.includes("in_progress")) ? down() : undefined });
  await app.event("session_start");
  const parent = await app.init(["Write parser"]);
  const list = app.list();
  list[0]!.tasks.push({ content: "Write docs", status: "in_progress" });
  unreachable = true;
  await app.edit(list);
  await childRef(parent, "Write docs");
  const warnings = app.mirrorFailures().map(args => String(args[0]));
  expect(warnings).toHaveLength(1);
  expect(warnings[0]).toContain("added");
  expect(warnings[0]).toContain("did not start it");
  expect(warnings[0]).not.toContain("did not take the latest change");
  unreachable = false;
  list[0]!.tasks[0]!.status = "pending";
  await app.edit(list);
  expect((await issueOf(await childRef(parent, "Write docs"))).metadata?.["todo.status"]).toBe("in_progress");
});

test("an outage behind a landed start warns once across passes that stay down, and the pass after recovery starts the item without a new warning", async () => {
  let stage: "up" | "write" | "blackout" = "up";
  const app = host({ before: (args: string[]) => stage === "blackout" || (stage === "write" && args.includes("todo.status") && args.some(a => a.includes("in_progress"))) ? down() : undefined });
  await app.event("session_start");
  const parent = await app.init(["Write parser"]);
  const list = app.list();
  list[0]!.tasks.push({ content: "Write docs", status: "in_progress" });
  stage = "write";
  await app.edit(list);
  const shown = () => app.mirrorFailures().map(args => String(args[0]));
  expect(shown()).toHaveLength(1);
  expect(shown()[0]).toContain("did not start it");
  stage = "blackout";
  list[0]!.tasks[0]!.status = "in_progress";
  await app.edit(list);
  list[0]!.tasks[0]!.status = "pending";
  await app.edit(list);
  expect(shown()).toHaveLength(1);
  stage = "up";
  list[0]!.tasks[0]!.status = "in_progress";
  await app.edit(list);
  expect(shown()).toHaveLength(1);
  expect((await issueOf(await childRef(parent, "Write docs"))).metadata?.["todo.status"]).toBe("in_progress");
});

test("a ticket's status reset that meets an outage already shown still warns that nothing tries it again", async () => {
  let unreachable = false;
  const app = host({ before: (args: string[]) => unreachable && args[0] === "meta" && args.includes("todo.status") && !args.includes("completed") ? down() : undefined });
  await app.event("session_start");
  const a = await issue("Ticket A");
  const item = `v2test#${a}: write the script`;
  await app.call({ op: "init", items: [item, "Plain task"] });
  expect((await app.call({ op: "done", task: item })).isError).toBeUndefined();
  const list = app.list();
  const plain = list[0]!.tasks.find(t => t.content === "Plain task")!;
  plain.status = plain.status === "pending" ? "in_progress" : "pending";
  unreachable = true;
  await app.edit(list);
  const shown = () => app.mirrorFailures().map(args => String(args[0]));
  expect(shown().filter(w => w.includes("did not take the latest change"))).toHaveLength(1);
  list[0]!.tasks.find(t => t.content === item)!.status = "pending";
  await app.edit(list);
  expect(shown().filter(w => w.includes("did not write the ticket's todo.status") && w.includes("nothing tries again"))).toHaveLength(1);
  expect(shown().filter(w => w.includes("did not take the latest change"))).toHaveLength(1);
  unreachable = false;
});

test("a pass with an outage behind a landed start and an outage of another step shows both lines, and a retry that stays down shows neither", async () => {
  let unreachable = false;
  const app = host({ before: (args: string[]) => unreachable && args.includes("todo.status") && !args.includes("completed") ? down() : undefined });
  await app.event("session_start");
  await app.init(["Write parser"]);
  const list = app.list();
  list[0]!.tasks[0]!.status = "pending";
  list[0]!.tasks.push({ content: "Write docs", status: "in_progress" });
  unreachable = true;
  await app.edit(list);
  const shown = () => app.mirrorFailures().map(args => String(args[0]));
  expect(shown().filter(w => w.includes("did not start it"))).toHaveLength(1);
  expect(shown().filter(w => w.includes("did not take the latest change"))).toHaveLength(1);
  await app.edit(list);
  expect(shown()).toHaveLength(2);
  unreachable = false;
});

test("omp records nothing the shell ran and advertises no docbank form: a done refused for an open child lists no run, and the lead's own close reaches Kata as written", async () => {
  const app = host(); await app.event("session_start");
  const parent = await app.init(["Write parser"]);
  const child = await childRef(parent, "Write parser");
  await app.event("tool_result", { toolName: "bash", input: { command: "bun test" }, isError: false, details: { exitCode: 0 } });
  const refused = await app.call({ op: "done", task: "Write parser" });
  expect(refused.isError).toBe(true);
  expect(refused.content[0].text).not.toContain("seen since");
  expect(refused.content[0].text).not.toContain("docbank");
  const short = "Fixed the parser and ran the tests";
  await app.close("Write parser", { message: `${short} again, end to end.`, evidence: ["test:bun test"] });
  expect((await app.call({ op: "done", task: "Write parser" })).isError).toBeUndefined();
  const closes = await closesOf(child);
  expect(closes).toHaveLength(1);
  expect(closes[0].payload.message).toBe(`${short} again, end to end.`);
});

test("a refused step is told on the todo result, which still shows the plan, and is sent again with the next list", async () => {
  let refusing = false;
  const app = host({ before: (args: string[]) => refusing && args[0] === "create" && args.includes("Refused step") ? refuse("create refused by the test") : undefined });
  await app.event("session_start");
  const parent = await app.init(["Write parser"]);
  refusing = true;
  const told = textOf(await app.call({ op: "append", items: ["Refused step"] }));
  expect(told).toContain("create refused by the test");
  expect(told).toContain("with the next change to the list");
  expect(await titles(parent)).toEqual(["Write parser"]);
  refusing = false;
  expect((await app.call({ op: "append", items: ["Write docs"] })).isError).toBeUndefined();
  expect(await titles(parent)).toEqual(["Refused step", "Write docs", "Write parser"]);
});

test("after a move, a step omp's own start moves on is not made again under the new parent", async () => {
  const claimed = refOf(await issue("Claim beside an unfinished list"));
  const app = host(); await app.event("session_start");
  const parent = await app.init(["First old", "Second old"]);
  for (const step of ["First old", "Second old"]) await kata(["close", await childRef(parent, step), "--wontfix", "--message", "Closed by the test so that the plan has nothing open when the next issue is claimed.", "--json"]);
  await kata(["claim", claimed, "--json"]);
  await claimOutput(app, `kata claim ${claimed} --agent`);
  // omp starts the next open item of its list by itself.
  expect((await app.call({ op: "done", task: "First old" })).isError).toBeUndefined();
  expect(app.list()[0]!.tasks.find(t => t.content === "Second old")!.status).toBe("in_progress");
  expect(await titles(claimed)).toEqual([]);
});
