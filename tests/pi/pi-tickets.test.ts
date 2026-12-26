import { expect, test } from "bun:test";
import { mkdirSync } from "node:fs";
import path from "node:path";
import { isRead } from "../../core/kata-cli";
import { attachmentIdOf, docbankLink, eventually, withBound } from "../support/kata-fixture";
import { revisionConflict } from "../support/kata-errors";
import { piFixture } from "./pi-fixture";
import { LIMITS } from "../../plugins/pi/core/limits";

// The pi todo tool against a real Kata, for ticket items and replacement: done with evidence, block, replace and a ticket close held until its open children close.
// The omp tests (v2-tickets, v2-claims) cover the same plan-to-ticket rules, but omp's agent closes a ticket itself; only pi's tool closes it from `done`.
const { scratch, run, kata, show, issue, unique, host, down, evidence, message, commentsOf, closesOf, labelsOf } = piFixture();
// A session start, a stop and a claim's result wait for their Kata step only `boundMs` and let it run on: a test that reads what the step did
// raises the bound, or a loaded machine outruns it.
const bounded = <T>(fn: () => Promise<T>) => withBound(LIMITS, 10_000, fn);
const start = async (options: { sid?: string; entries?: unknown[]; before?: (args: string[], opts: any) => unknown } = {}) => {
  const app = await host(options);
  await bounded(() => app.event("session_start", { reason: options.sid ? "resume" : "startup" }));
  return app;
};
const stop = (app: Pick<Awaited<ReturnType<typeof host>>, "event">) => bounded(() => app.event("agent_before_settle", { outcome: "completed", entries: [], context: { contextMessages: [] } }));
const copy = (entries: unknown[]) => JSON.parse(JSON.stringify(entries));
const kataWrites = (calls: string[][]) => calls.filter(args => !isRead(args));
const blockingComments = async (ref: string) => (await commentsOf(ref)).filter(c => /open child|open children/.test(c));
const closeCalls = (app: { calls: string[][] }, ref: string) => app.calls.filter(c => c[0] === "close" && c[1].endsWith(`#${ref}`));
const claimed = async (app: { event: (name: string, data?: unknown) => Promise<unknown> }, title: string) => {
  const ticket = await issue(title); await kata(["claim", ticket, "--json"]);
  await app.event("tool_result", { toolName: "bash", input: { command: `kata claim pitest#${ticket}` }, content: [{ type: "text", text: "claimed" }], isError: false, details: { exitCode: 0 } });
  return ticket;
};

test("a drop that cites superseded-by is refused whole when a ticket item is among the tasks, and quotes a plan item's ref", async () => {
  const app = await start();
  const t = await issue("Ticket for drop");
  await app.call({ op: "init", items: ["Plain one", `pitest#${t}: ticket step`] });
  const refused = await app.call({ op: "drop", phase: "Tasks", message: "Replaced by other work.", evidence: ["superseded-by:Plain one"] });
  expect(refused.isError).toBe(true);
  expect(refused.content[0].text).toContain(`kata close pitest#${t} --superseded-by pitest#`);
  expect(refused.content[0].text).not.toContain("superseded-by Plain one");
  const view = await app.call({ op: "view" });
  expect(view.content[0].text).toMatch(/\[[ \/]\] Plain one/);
  expect(view.content[0].text).not.toContain("[x] Plain one");
});

test("a drop or rm that closes a task as wontfix points at the other close reasons; one that cites a reason does not", async () => {
  const app = await start();
  await app.call({ op: "init", items: ["Keep", "Gone one", "Gone two", "Gone three"] });
  const wontfix = await app.call({ op: "drop", task: "Gone one", message: "Not needed any more." });
  expect(wontfix.content[0].text).toContain("superseded-by:<ref> or duplicate-of:<ref>");
  expect((await app.call({ op: "rm", task: "Gone two", message: "Not needed any more." })).content[0].text).toContain("superseded-by:<ref> or duplicate-of:<ref>");
  const cited = await app.call({ op: "drop", task: "Gone three", message: "Same as Keep.", evidence: ["duplicate-of:Keep"] });
  expect(cited.content[0].text).not.toContain("superseded-by:<ref>");
});

test("done on an item of a ticket whose first step was blocked clears the ticket's attention", async () => {
  const app = await start();
  const b = await issue("Ticket B");
  await app.call({ op: "init", items: [`pitest#${b}: first step`, `pitest#${b}: second step`] });
  await app.call({ op: "block", task: `pitest#${b}: first step`, reason: "Waiting on a vendor reply" });
  const done = await app.call({ op: "done", task: `pitest#${b}: first step`, message, evidence });
  expect(done.isError).toBeUndefined();
  const after = (await show(b)).issue;
  expect(after.status).toBe("open");
  expect(after.metadata["work.attention"]).toBe("ok");
  expect(after.metadata["work.attention_msg"]).toBeUndefined();
});

test("a claimed ticket named by an item closes once its plan children close, with the ticket item's evidence", async () => {
  const app = await start();
  const ticket = await claimed(app, "Claimed ticket");
  const init = await app.call({ op: "init", items: [`pitest#${ticket}: write the greeting`, "Add the ignore file"] });
  expect(init.isError, init.content[0].text).toBeUndefined();
  expect(init.details.kata.parent).toBe(`pitest#${ticket}`);
  await app.call({ op: "done", task: `pitest#${ticket}: write the greeting`, message, evidence: ["test:ticket item evidence"] });
  expect((await show(ticket)).issue.status).toBe("open");
  expect(await blockingComments(ticket)).toHaveLength(1);
  expect((await blockingComments(ticket))[0]).toMatch(/that child is closed/);
  const last = await app.call({ op: "done", task: "Add the ignore file", message, evidence });
  expect(last.isError, last.content[0].text).toBeUndefined();
  const closed = await show(ticket);
  expect(closed.issue.status).toBe("closed");
  expect(await closesOf(ticket)).toHaveLength(1);
  expect(JSON.stringify(closed)).toContain("test:ticket item evidence");
  expect(await blockingComments(ticket)).toHaveLength(1);
});

test("an umbrella ticket stays open after its outside children close, even across resume", async () => {
  const app = await start();
  const umbrella = await issue("Umbrella with outside child"), other = await issue("Other ticket");
  const outside = await issue("Outside child", { parent: umbrella });
  await app.call({ op: "init", items: [`pitest#${umbrella}: finish the umbrella`, `pitest#${other}: unrelated step`] });
  const finished = await app.call({ op: "done", task: `pitest#${umbrella}: finish the umbrella`, message, evidence });
  // The result itself says the ticket stays open and names what holds it.
  expect(finished.content[0].text).toContain(`pitest#${umbrella} stays open: pitest#${outside}`);
  expect(await blockingComments(umbrella)).toHaveLength(1);
  expect((await blockingComments(umbrella))[0]).toMatch(/outside this todo plan/);
  expect((await blockingComments(umbrella))[0]).toMatch(/close the ticket yourself/);
  await kata(["close", outside, "--done", "--message", message, "--test", "closed outside", "--json"]);
  await app.call({ op: "done", task: `pitest#${other}: unrelated step`, message, evidence });
  const resumed = await start({ sid: app.sid, entries: copy(app.entries) });
  await resumed.call({ op: "view" }); await resumed.event("session_shutdown", { reason: "quit" });
  expect((await show(umbrella)).issue.status).toBe("open");
  expect((await show(other)).issue.status).toBe("closed");
  expect(closeCalls(app, umbrella)).toHaveLength(1);
  expect(closeCalls(resumed, umbrella)).toHaveLength(0);
});

test("a pending ticket close survives resume and closes once the children close", async () => {
  const first = await start();
  const ticket = await claimed(first, "Resumed ticket");
  await first.call({ op: "init", items: [`pitest#${ticket}: ship it`, "Plain step"] });
  await first.call({ op: "done", task: `pitest#${ticket}: ship it`, message, evidence: ["test:survives resume"] });
  const resumed = await start({ sid: first.sid, entries: copy(first.entries) });
  const child = (await show(ticket)).children[0].short_id;
  await kata(["close", child, "--done", "--message", message, "--test", "closed outside", "--json"]);
  await resumed.event("session_shutdown", { reason: "quit" });
  const closed = await show(ticket);
  expect(closed.issue.status).toBe("closed");
  expect(JSON.stringify(closed)).toContain("test:survives resume");
  expect(await blockingComments(ticket)).toHaveLength(1);
});

test("a done replayed after the close failed leaves one comment and closes once", async () => {
  let outage = true;
  const app = await start({ before: (args: string[]) => args[0] === "close" && outage ? down() : undefined });
  const a = await issue("Ticket A");
  await app.call({ op: "init", items: [`pitest#${a}: only step`] });
  await app.call({ op: "start", task: `pitest#${a}: only step` });
  const failed = await app.call({ op: "done", message, evidence });
  expect(failed.isError).toBe(true);
  // The done comment goes with the close: none for a close that did not land.
  expect(await commentsOf(a)).toEqual([]);
  outage = false;
  const replayed = await app.call({ op: "done", task: `pitest#${a}: only step`, message, evidence });
  expect(replayed.isError).toBeUndefined();
  expect(await commentsOf(a)).toHaveLength(1);
  expect((await show(a)).issue.status).toBe("closed");
  expect(await closesOf(a)).toHaveLength(1);
});

test("the item-to-ticket record survives a resumed session", async () => {
  const first = await start();
  const a = await issue("Ticket A");
  await first.call({ op: "init", items: [`pitest#${a}: first step`, `pitest#${a}: second step`] });
  await first.call({ op: "done", task: `pitest#${a}: first step`, message, evidence });
  const resumed = await start({ sid: first.sid, entries: copy(first.entries) });
  const view = (await resumed.call({ op: "view" })).content[0].text;
  expect(view).toContain(`[x] pitest#${a}: first step\n`);
  expect(view).not.toContain(`first step (pitest#${a})`);
  expect(view).toMatch(new RegExp(`\\[ \\] pitest#${a}: second step$`));
  expect((await resumed.call({ op: "done", task: `pitest#${a}: second step`, message, evidence })).isError).toBeUndefined();
  expect((await show(a)).issue.status).toBe("closed");
  expect(await commentsOf(a)).toHaveLength(2);
});

test("view retries a held ticket close in a plan of ticket items alone", async () => {
  const app = await start();
  const parent = await issue("View parent ticket");
  const child = await issue("View child ticket", { parent });
  await app.call({ op: "init", items: [`pitest#${parent}: finish the parent`, `pitest#${child}: finish the child`] });
  await app.call({ op: "done", task: `pitest#${parent}: finish the parent`, message, evidence: ["test:held until view"] });
  expect((await show(parent)).issue.status).toBe("open");
  await kata(["close", child, "--done", "--message", message, "--test", "closed outside", "--json"]);
  const viewed = await app.call({ op: "view" });
  expect(viewed.isError).toBeUndefined();
  expect((await show(parent)).issue.status).toBe("closed");
});

test("init with replace closes the open tasks missing from the new list", async () => {
  const app = await start();
  const parent = await app.init(["Old task", "Kept task"]);
  const result = await app.call({ op: "init", items: ["Kept task", "New task"], replace: true });
  expect(result.isError).toBeUndefined();
  const children = (await show(parent)).children;
  const old = children.find((c: any) => c.title === "Old task");
  expect(old.status).toBe("closed"); expect(old.closed_reason).toBe("wontfix");
  expect(children.find((c: any) => c.title === "Kept task").status).toBe("open");
  expect(children.find((c: any) => c.title === "New task").status).toBe("open");
});

test("init without replace refuses open ticket-named items and writes nothing to Kata", async () => {
  const ticket = `pitest#${await issue("Named work")}`;
  const app = await start();
  await app.call({ op: "init", items: [`${ticket}: do the named work`] });
  const before = await show(ticket);
  const mark = app.calls.length;
  const result = await app.call({ op: "init", items: ["Something else"] });
  expect(result.isError).toBe(true);
  expect(result.content[0].text).toContain(`${ticket}: do the named work`);
  expect(kataWrites(app.calls.slice(mark))).toEqual([]);
  expect(await show(ticket)).toEqual(before);
});

test("init with a bare short id that resolves in the session project refuses to abandon that ticket's open children", async () => {
  const other = path.join(scratch, `other-${unique()}`); mkdirSync(other);
  await kata(["init", "--project", "pialpha", "--json"], other);
  const alpha = await issue("Alpha parent", { workspace: other });
  const beta = await issue("Beta parent");
  await issue("Beta open child", { parent: beta, meta: ["todo.phase=Tasks", "todo.status=pending"] });
  // Short ids are random per project, so route the bare id to the session project's ticket.
  const app = await start({ before: (args: string[], opts: any) => args.includes(alpha) ? run(args.map(a => a === alpha ? `pitest#${beta}` : a), opts.cwd, opts.timeout, undefined, opts.input) : undefined });
  await app.call({ op: "init", ref: `pialpha#${alpha}`, items: ["Alpha child"] });
  const mark = app.calls.length;
  const result = await app.call({ op: "init", ref: alpha, items: ["Alpha child"] });
  expect(result.isError).toBe(true);
  expect(kataWrites(app.calls.slice(mark))).toEqual([]);
  expect((await show(beta)).children.map((c: any) => c.status)).toEqual(["open"]);
});

test("a claim the plan keeps its parent against is told with the claim's own result, once, and not again with the next todo result", async () => {
  const app = await start();
  const other = `pitest#${await issue("Late claim")}`;
  await app.call({ op: "init", items: ["Pi first task"] });
  await kata(["claim", other, "--json"]);
  const claim = async () => (await bounded(() => app.event("tool_result", { toolName: "bash", input: { command: `kata claim ${other} --agent` }, content: [{ type: "text", text: "claimed" }], isError: false, details: { exitCode: 0 } })) as any)?.content?.map((part: any) => part.text).join("\n") ?? "";
  const told = await claim();
  expect(told).toContain(`Kata: claimed ${other}. This session still adds`);
  expect(told).toContain(`claim ${other} again`);
  expect(await claim()).not.toContain("still adds");
  const next = await app.call({ op: "append", items: ["Pi second task"] });
  expect(next.content.map((part: any) => part.text).join("\n")).not.toContain("not the plan parent");
});

test("plan tasks carry the plan label, a ticket item's ticket does not, and the ready queue without the label leaves the tasks out", async () => {
  const app = await start();
  const t = await issue("Ticket beside plan label");
  await app.call({ op: "init", items: ["Pi labelled task", "Pi second task", `pitest#${t}: ticket step`] });
  const all = (await kata(["list", "--status", "all", "--limit", "0", "--json"])).issues;
  for (const title of ["Pi labelled task", "Pi second task"]) expect(await labelsOf(`pitest#${all.find((i: any) => i.title === title).short_id}`)).toContain("kata-plan");
  expect(await labelsOf(`pitest#${t}`)).not.toContain("kata-plan");
  const queue = (await kata(["ready", "--unowned", "--no-label", "kata-plan", "--json"])).issues.map((i: any) => i.title);
  expect(queue.some((title: string) => title.startsWith("Ticket beside plan label"))).toBe(true);
  expect(queue).not.toContain("Pi second task");
});

test("a ticket item done with a short message extends the note, and the item that closes the ticket sends the extended text to the close", async () => {
  const app = await start();
  const ticket = await claimed(app, "Short message ticket");
  const first = `pitest#${ticket}: write the greeting`;
  await app.call({ op: "init", items: [first, "Add the ignore file"] });
  const partial = await app.call({ op: "done", task: first, message: "Wrote it", evidence: ["test:bun test"] });
  expect(partial.isError, partial.content[0].text).toBeUndefined();
  expect((await show(ticket)).issue.status).toBe("open");
  // The ticket waits on a plan task, so its close is held and the done comment waits for it.
  expect((await commentsOf(ticket)).filter(c => c.startsWith("Todo item done"))).toEqual([]);
  await app.call({ op: "done", task: "Add the ignore file", message, evidence });
  expect((await show(ticket)).issue.status).toBe("closed");
  expect((await commentsOf(ticket)).some(c => c.includes("Wrote it; verified by test:bun test\nEvidence: test:bun test"))).toBe(true);
  await app.call({ op: "start", task: first });
  const ticketTwo = await claimed(app, "Closing ticket");
  const solo = await app.call({ op: "append", items: [`pitest#${ticketTwo}: only step`] });
  expect(solo.isError, solo.content[0].text).toBeUndefined();
  const closed = await app.call({ op: "done", task: `pitest#${ticketTwo}: only step`, message: "Did it", evidence: ["test:bun test"] });
  expect(closed.isError, closed.content[0].text).toBeUndefined();
  expect((await show(ticketTwo)).issue.status).toBe("closed");
  expect((await closesOf(ticketTwo))[0].payload.message).toBe(`Did it; verified by test:bun test (item: pitest#${ticketTwo}: only step; pitest#${ticketTwo})`);
});

test("a ticket item's done refused for evidence lists what the shell ran since the item started", async () => {
  const app = await start();
  const t = await issue("Ticket for suggestion");
  await app.call({ op: "init", items: [`pitest#${t}: only step`] });
  await app.call({ op: "start", task: `pitest#${t}: only step` });
  await app.event("tool_result", { toolName: "bash", input: { command: "bun test" }, isError: false, content: [{ type: "text", text: "ok" }] });
  const refused = await app.call({ op: "done", task: `pitest#${t}: only step`, message, evidence: [] });
  expect(refused.isError).toBe(true);
  expect(refused.content[0].text).toContain("Kata: seen since");
  expect(refused.content[0].text).toContain("test:bun test (exit 0)");
});

// `docbank:` evidence on a ticket item is linked to the ticket only when that done closes it; the order is link, close, and the close carries the done comment.
const ticketCalls = (app: { calls: string[][] }, ticket: string) => app.calls.filter(c => (c[0] === "docbank" ? c[3] : c[1])?.endsWith(`#${ticket}`) && ["docbank", "comment", "close"].includes(c[0]));

test("the item that closes a ticket links the Docbank file to the ticket, then closes with the comment, the key, the revision guard and the attachment", async () => {
  const link = docbankLink({ kata });
  const app = await start({ before: link.before });
  const ticket = await claimed(app, "Ticket with a document");
  const item = `pitest#${ticket}: write the report`;
  await app.call({ op: "init", items: [item] });
  const done = await app.call({ op: "done", task: item, message, evidence: ["docbank:/reports/r.pdf"] });
  expect(done.isError, done.content[0].text).toBeUndefined();
  const id = attachmentIdOf("/reports/r.pdf");
  expect(link.links).toHaveLength(1);
  expect(link.links[0][3]).toEndWith(`#${ticket}`);
  const order = ticketCalls(app, ticket).map(c => c[0]);
  expect(order).toEqual(["docbank", "close"]);
  const close = closeCalls(app, ticket)[0];
  expect(close).toContain("--comment");
  expect(close).toContain("--idempotency-key");
  expect(close).toContain("--if-match");
  expect(close).toContain(`attachment:${id}`);
  expect((await show(ticket)).issue.status).toBe("closed");
  expect((await commentsOf(ticket)).some(c => c.includes(`Evidence: docbank:/reports/r.pdf (attachment:${id})`))).toBe(true);
});

test("an item whose ticket stays open links nothing and keeps the docbank evidence as written in its note", async () => {
  const link = docbankLink({ kata });
  const app = await start({ before: link.before });
  const ticket = await claimed(app, "Ticket with two items");
  const first = `pitest#${ticket}: first step`;
  await app.call({ op: "init", items: [first, `pitest#${ticket}: second step`] });
  const done = await app.call({ op: "done", task: first, message, evidence: ["docbank:/reports/r.pdf"] });
  expect(done.isError, done.content[0].text).toBeUndefined();
  expect(link.links).toEqual([]);
  expect(closeCalls(app, ticket)).toEqual([]);
  expect((await commentsOf(ticket)).some(c => c.includes("Evidence: docbank:/reports/r.pdf"))).toBe(true);
  expect((await show(ticket)).issue.status).toBe("open");
});

test("a ticket close held for its open children carries the attachment, and the replay with the key links nothing", async () => {
  const link = docbankLink({ kata });
  const app = await start({ before: link.before });
  const ticket = await claimed(app, "Ticket held with a document");
  const item = `pitest#${ticket}: write the report`;
  await app.call({ op: "init", items: [item, "Add the ignore file"] });
  expect((await app.call({ op: "done", task: item, message, evidence: ["docbank:/reports/r.pdf"] })).isError).toBeUndefined();
  expect((await show(ticket)).issue.status).toBe("open");
  const last = await app.call({ op: "done", task: "Add the ignore file", message, evidence });
  expect(last.isError, last.content[0].text).toBeUndefined();
  expect((await show(ticket)).issue.status).toBe("closed");
  expect(link.links).toHaveLength(1);
  const [close] = await closesOf(ticket);
  expect(close.payload.evidence.some((e: any) => e.attachment_id === attachmentIdOf("/reports/r.pdf"))).toBe(true);
});

test("a ticket close that fails after the link errors naming the attachment, and the retry reuses it", async () => {
  const link = docbankLink({ kata });
  let failing = true;
  const app = await start({ before: (args: string[]) => args[0] === "close" && failing ? revisionConflict() : link.before(args) });
  const ticket = await claimed(app, "Ticket close fails once");
  const item = `pitest#${ticket}: write the report`;
  await app.call({ op: "init", items: [item] });
  const first = await app.call({ op: "done", task: item, message, evidence: ["docbank:/reports/r.pdf"] });
  expect(first.isError).toBe(true);
  expect(first.content[0].text).toContain(`attachment:${attachmentIdOf("/reports/r.pdf")}`);
  failing = false;
  const second = await app.call({ op: "done", task: item, message, evidence: ["docbank:/reports/r.pdf"] });
  expect(second.isError, second.content[0].text).toBeUndefined();
  expect(link.links).toHaveLength(2);
  expect((await show(ticket)).issue.status).toBe("closed");
});

// A ticket item parked on a PR: the ticket carries the PR, the item keeps its own, and a resumed session's sweep closes the item once gh says the PR merged.
const PR = "https://github.com/o/r/pull/9";
const ghMerged = (asked: string[] = []) => (args: string[]) => args[0] === "pr" ? (asked.push(args[2]), { code: 0, stdout: JSON.stringify({ state: "MERGED" }), stderr: "", killed: false }) : undefined;

test("a ticket item blocked with pr: parks the ticket's wait on the PR, and the sweep closes the item and the ticket it was the last item of", async () => {
  const app = await start();
  const t = await issue("Ticket parked on a PR");
  await app.call({ op: "init", items: [`pitest#${t}: ship it`] });
  const blocked = await app.call({ op: "block", task: `pitest#${t}: ship it`, reason: "review", evidence: [`pr:${PR}`] });
  expect(blocked.isError, blocked.content?.[0]?.text).toBeUndefined();
  expect((await show(t)).issue.metadata).toMatchObject({ "work.pr_url": PR, "work.attention": "needs-human", "todo.status": "blocked" });
  await app.event("session_shutdown", { reason: "quit" });
  const asked: string[] = [];
  const resumed = await start({ sid: app.sid, entries: copy(app.entries), before: ghMerged(asked) });
  await resumed.call({ op: "view" });
  await eventually(async () => (await show(t)).issue.status, "closed");
  expect(asked).toEqual([PR]);
  expect((await closesOf(t))[0].payload.evidence).toEqual(expect.arrayContaining([expect.objectContaining({ type: "pr", url: PR })]));
  expect((await show(t)).issue.metadata["work.attention"]).toBe("ok");
});

test("another item of the ticket starting clears the parked item's mark, keeps work.pr_url, and the sweep still finds the item by its saved PR", async () => {
  const app = await start();
  const t = await issue("Ticket with two items");
  await app.call({ op: "init", items: [`pitest#${t}: first`, `pitest#${t}: second`] });
  await app.call({ op: "block", task: `pitest#${t}: first`, reason: "review", evidence: [`pr:${PR}`] });
  const started = await app.call({ op: "start", task: `pitest#${t}: second` });
  expect(started.isError, started.content?.[0]?.text).toBeUndefined();
  const meta = (await show(t)).issue.metadata;
  expect(meta["work.pr_url"]).toBe(PR);
  expect(meta["work.attention"]).toBe("ok");
  await app.event("session_shutdown", { reason: "quit" });
  const asked: string[] = [];
  const resumed = await start({ sid: app.sid, entries: copy(app.entries), before: ghMerged(asked) });
  await resumed.call({ op: "view" });
  await eventually(async () => (await commentsOf(t)).some(c => c.includes('Todo item done: "pitest#' + t + ': first"')), true);
  expect(asked).toEqual([PR]);
  expect((await show(t)).issue.status).toBe("open");
});

test("a block, parked on a PR or not, starts neither a pending ticket item nor a pending plain task", async () => {
  const app = await start();
  const t = await issue("Ticket after a parked block");
  await app.call({ op: "init", items: ["Ship it", `pitest#${t}: next step`] });
  const parked = await app.call({ op: "block", task: "Ship it", reason: "review", evidence: [`pr:${PR}`] });
  expect(parked.isError, parked.content?.[0]?.text).toBeUndefined();
  expect(parked.content[0].text).toMatch(/\[ \] .*next step/);
  expect(parked.content[0].text).not.toContain("Started");
  expect((await show(t)).issue.metadata["todo.status"]).not.toBe("in_progress");
  const t2 = await issue("Ticket after a plain block");
  await app.call({ op: "init", items: ["Ship two", `pitest#${t2}: next step`], replace: true });
  const plain = await app.call({ op: "block", task: "Ship two", reason: "waiting" });
  expect(plain.content[0].text).toMatch(/\[ \] .*next step/);
  expect(plain.content[0].text).not.toContain("Started");
  expect((await show(t2)).issue.metadata["todo.status"]).not.toBe("in_progress");
});

test("while a task is parked on its PR, a later append starts nothing and does not claim a pending ticket item", async () => {
  const app = await start();
  const t = await issue("Ticket after a parked block and an append");
  await app.call({ op: "init", items: ["Ship it", `pitest#${t}: next step`] });
  await app.call({ op: "block", task: "Ship it", reason: "review", evidence: [`pr:${PR}`] });
  const appended = await app.call({ op: "append", items: ["Write notes"] });
  expect(appended.isError, appended.content?.[0]?.text).toBeUndefined();
  expect(appended.content[0].text).toMatch(/\[ \] .*next step/);
  expect(appended.content[0].text).toMatch(/\[ \] Write notes/);
  expect((await show(t)).issue.metadata["todo.status"]).not.toBe("in_progress");
});

test("a block that parks a task on its PR leaves the next plain task pending, and done starts it", async () => {
  const app = await start();
  await app.call({ op: "init", items: ["Ship it", "Plain follow-up", "Last one"] });
  const parked = await app.call({ op: "block", task: "Ship it", reason: "review", evidence: [`pr:${PR}`] });
  expect(parked.content[0].text).toMatch(/\[ \] Plain follow-up/);
  expect(parked.content[0].text).not.toContain("Started");
  await app.call({ op: "start", task: "Plain follow-up" });
  const done = await app.call({ op: "done", task: "Plain follow-up", message, evidence });
  expect(done.content[0].text).toMatch(/\[\/\] Last one/);
});

test("a ticket close Kata refuses for lack of confirmation says what to do; the retry with confirmed evidence closes and posts the done comment then", async () => {
  let closes = 0, retried: string[] = [];
  const refused = { code: 5, stdout: "", stderr: `${JSON.stringify({ error: { kind: "conflict", code: "confirmation_required", message: "verify.required=true requires confirmed evidence", hint: "Post a claim comment first.", exit_code: 5 } })}\n` };
  const app = await start({ before: (args: string[], opts: any) => {
    if (args[0] === "close" && closes++ === 0) return refused;
    if (args[0] === "close") { retried = args; return run(args.filter((a, i) => !(a.startsWith("confirmed:") && args[i - 1] === "--evidence") && !(a === "--evidence" && args[i + 1]?.startsWith("confirmed:"))), opts.cwd, opts.timeout, undefined, opts.input); }
    return undefined;
  } });
  const ticket = await claimed(app, "Needs confirmation");
  await app.call({ op: "init", items: [`pitest#${ticket}: only step`] });
  const first = await app.call({ op: "done", task: `pitest#${ticket}: only step`, message, evidence: ["test:first proof"] });
  expect(first.isError).toBe(true);
  expect(first.content[0].text).toContain("confirmed:c:<claim>");
  expect((await show(ticket)).issue.status).toBe("open");
  // The refused attempt posted nothing, so the retry's close carries the only done comment.
  const at = (await commentsOf(ticket)).length;
  const second = await app.call({ op: "done", task: `pitest#${ticket}: only step`, message, evidence: ["test:first proof", "confirmed:c:abc"] });
  expect(second.isError, second.content[0].text).toBeUndefined();
  expect(retried).toContain("confirmed:c:abc");
  expect((await show(ticket)).issue.status).toBe("closed");
  expect((await commentsOf(ticket)).length).toBe(at + 1);
  expect((await commentsOf(ticket)).at(-1)).toContain("confirmed:c:abc");
});

test("a ticket close Kata refuses under a code the plugin does not map shows Kata's message as it is", async () => {
  const refused = { code: 2, stdout: "", stderr: `${JSON.stringify({ error: { kind: "validation", code: "validation", message: "close rejected", exit_code: 2 } })}\n` };
  const app = await start({ before: (args: string[]) => args[0] === "close" ? refused : undefined });
  const ticket = await claimed(app, "Refused close");
  await app.call({ op: "init", items: [`pitest#${ticket}: only step`] });
  const result = await app.call({ op: "done", task: `pitest#${ticket}: only step`, message, evidence });
  expect(result.isError).toBe(true);
  expect(result.content[0].text).toContain("close rejected");
});

test("a claim after every task left the plan moves it to the claimed issue", async () => {
  const app = await start();
  const other = `pitest#${await issue("Claim on a finished plan")}`;
  await app.call({ op: "init", items: ["Pi finished task"] });
  await app.call({ op: "rm", task: "Pi finished task" });
  await kata(["claim", other, "--json"]);
  const told = (await bounded(() => app.event("tool_result", { toolName: "bash", input: { command: `kata claim ${other} --agent` }, content: [{ type: "text", text: "claimed" }], isError: false, details: { exitCode: 0 } })) as any).content.map((part: any) => part.text).join("\n");
  expect(told).toContain(`go under ${other}`);
  expect((await app.call({ op: "append", items: ["Pi next task"] })).isError).toBeFalsy();
  expect((await show(other)).children.map((c: any) => c.title)).toEqual(["Pi next task"]);
});

test("pi's stop reminder leaves out what asks for a person and tells a ticket action apart", async () => {
  const app = await start();
  const t = await issue("Ticket under review");
  await app.call({ op: "init", items: ["Sign off", `pitest#${t}: review step`] });
  const ref = /Sign off \((pitest#\w+)\)/.exec((await app.call({ op: "view" })).content[0].text)![1]!;
  await kata(["meta", "set", ref, "work.attention", "needs-human", "--json"]);
  const reminder = (await stop(app)).entries[0].content;
  expect(reminder).not.toContain("Sign off");
  expect(reminder).toContain("pending, ticket action");
  expect(reminder).toContain("leave its ticket for review");
  expect(reminder).not.toContain("done with evidence");
  await kata(["meta", "set", `pitest#${t}`, "work.attention", "needs-human", "--json"]);
  await app.event("tool_result", { toolName: "read", isError: false });
  expect(await stop(app)).toBeUndefined();
});

test("a ticket item sent back to pending does not claim a ticket somebody released", async () => {
  const app = await start();
  const t = await issue("Released ticket");
  const item = `pitest#${t}: paused step`;
  await app.call({ op: "init", items: [item] });
  await app.call({ op: "block", task: item, reason: "Waiting on a vendor reply" });
  await kata(["unassign", `pitest#${t}`, "--json"]);
  const unblocked = await app.call({ op: "unblock", task: item });
  expect(unblocked.isError).toBeUndefined();
  const after = (await show(t)).issue;
  expect(after.owner ?? null).toBeNull();
  expect(after.metadata["todo.status"]).toBe("pending");
});

test("a resumed session takes back Kata's session-end flag and still reminds of the ticket", async () => {
  const app = await start();
  const t = await issue("Ticket left open");
  await app.call({ op: "init", items: [`pitest#${t}: left step`] });
  // Kata flags only a claimed ticket, and init claims none.
  await app.call({ op: "start", task: `pitest#${t}: left step` });
  await kata(["meta", "set", `pitest#${t}`, "work.attention", "needs-human", "--json"]);
  await kata(["meta", "set", `pitest#${t}`, "work.attention_msg", "session ended without hand-off", "--json"]);
  const resumed = await start({ sid: app.sid, entries: copy(app.entries) });
  // The start does not wait for the clear, which is two writes.
  await eventually(async () => (await show(t)).issue.metadata["work.attention_msg"], undefined);
  expect((await show(t)).issue.metadata["work.attention"]).toBe("ok");
  const stopped = await stop(resumed);
  expect(stopped.entries[0].content).toContain("left step");
});

test("a ticket step waiting on a PR does not silence the ticket's other step", async () => {
  const app = await start();
  const t = await issue("Two step ticket");
  await app.call({ op: "init", items: [`pitest#${t}: implement it`, `pitest#${t}: write docs`] });
  await app.call({ op: "block", task: `pitest#${t}: implement it`, evidence: ["pr:https://github.com/o/r/pull/7"] });
  const stopped = await stop(app);
  expect(stopped.entries[0].content).toContain("write docs");
});
