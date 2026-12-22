import { expect, test } from "bun:test";
import { eventually, holdKata, shortened } from "../support/kata-fixture";
import { LIMITS } from "../../plugins/oh-my-pi/core/limits";
import { revisionConflict } from "../support/kata-errors";
import { OMP_KEYS } from "../support/host-keys";
import { metaWrite, touches } from "./omp-host";
import { testKataMeets } from "../support/kata-version";
import { v2Tickets, notified, resultText, stays } from "./v2-tickets-host";

// The completed mark of a ticket, a plan-parent ticket among them, a delegate's close-first rule, and tickets a delegate holds or closed.
const { scratch, kata, show, childRef, issue, host, commentsOf, ran, closeRef, begin, todoStatusOf, claimedParent, closeChild } = v2Tickets();

const quick = (body: () => Promise<void>) => shortened(LIMITS, "todoApplyMs", 2000, body);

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
  expect(resultText(refused)).toMatch(/[Ll]eave the item open/);
  if (testKataMeets("0.27.0")) expect(resultText(refused)).toContain(`kata claim v2test#${a}`);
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
