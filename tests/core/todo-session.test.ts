import { expect, test } from "bun:test";
import { ConfirmationRequired } from "../../core/engine-state";
import { linkedKeptNote } from "../../core/wording";
import { LIMITS } from "../../core/limits";
import { daemonUnavailable, internalFailure, revisionConflict, siblingThrottle } from "../support/kata-errors";
import { attachmentIdOf, docbankLink, EVIDENCE, later, MESSAGE, planParent } from "../support/kata-fixture";
import { delegatesFixture } from "./delegates-fixture";

// The lead's `todo` tool at the core: Docbank evidence, the reads an op costs and the revision guard against another writer, the shell record a refused done names, and the stop reminder.
const { lead, resume, show, kata, fault, childRef, closesOf, ticketRef } = delegatesFixture();

type Lead = ReturnType<typeof lead>;
const call = (a: Lead, op: string, params: Record<string, unknown> = {}) => a.core.todo.apply(a.ctx, op, params);
const ok = async (a: Lead, op: string, params: Record<string, unknown> = {}) => {
  const result = await call(a, op, params);
  expect(result.failed, result.text).toBeFalsy();
  return result;
};

test("a done citing docbank:<path> links the file to the task's issue and closes with the attachment; docbank evidence on a drop is ignored", async () => {
  const link = docbankLink({ kata });
  fault.refuse = args => link.before(args);
  const a = lead();
  const parent = await a.plan(["Deliver the report", "Dropped item"]);
  await ok(a, "done", { task: "Deliver the report", message: MESSAGE, evidence: ["docbank:/reports/r.pdf"] });
  await ok(a, "drop", { task: "Dropped item", message: "Not needed any more because the work moved elsewhere.", evidence: ["docbank:/reports/r.pdf"] });
  const ref = await childRef(parent, "Deliver the report");
  expect(link.links).toHaveLength(1);
  expect(link.links[0][3]).toEndWith(ref.split("#")[1]);
  expect(link.links[0]).toContain("--reuse-existing");
  expect((await closesOf(ref))[0].payload.evidence).toEqual(expect.arrayContaining([expect.objectContaining({ type: "attachment", attachment_id: attachmentIdOf("/reports/r.pdf") })]));
});

test("a close that fails after the link errors naming the attachment, and the retry asks to reuse it", async () => {
  const link = docbankLink({ kata });
  let failing = true;
  fault.refuse = args => args[0] === "close" && failing ? revisionConflict() : link.before(args);
  const a = lead();
  const parent = await a.plan(["Ticket close fails once"]);
  const first = await call(a, "done", { task: "Ticket close fails once", message: MESSAGE, evidence: ["docbank:/reports/r.pdf"] });
  expect(first.failed).toBeTruthy();
  expect(first.text).toContain(`attachment:${attachmentIdOf("/reports/r.pdf")}`);
  failing = false;
  await ok(a, "done", { task: "Ticket close fails once", message: MESSAGE, evidence: ["docbank:/reports/r.pdf"] });
  expect(link.links.every(argv => argv.includes("--reuse-existing"))).toBe(true);
  expect((await show(await childRef(parent, "Ticket close fails once"))).issue.status).toBe("closed");
});

// A recorded `docbank attachments link` call: the issue's short id, the selector as given, and whether it reuses an attachment already made.
const linked = (link: ReturnType<typeof docbankLink>) => link.links.map(argv => {
  const [issue, selector, ...flags] = argv.slice(argv.indexOf("link") + 1);
  return { issue: issue.split("#").pop()!, selector, reuse: flags.includes("--reuse-existing") };
});
const closeCalls = (calls: string[][], ref: string) => calls.filter(args => args[0] === "close" && args[1].endsWith(ref.split("#").pop()!));
const cited = async (ref: string) => (await closesOf(ref.split("#").pop()!))[0].payload.evidence as any[];
const recordCalls = () => { const calls: string[][] = []; fault.holding = async args => { calls.push(args); }; return calls; };

test("a node id selector is linked as given, and a selector repeated in one done is linked and cited once", async () => {
  const link = docbankLink({ kata });
  fault.refuse = args => link.before(args);
  const calls = recordCalls();
  const a = lead();
  const parent = await a.plan(["Node id file"]);
  await ok(a, "done", { task: "Node id file", message: MESSAGE, evidence: ["docbank:1234", "docbank: 1234"] });
  const ref = await childRef(parent, "Node id file");
  expect(linked(link).map(l => l.selector)).toEqual(["1234"]);
  expect(closeCalls(calls, ref)[0].filter(arg => arg === `attachment:${attachmentIdOf("1234")}`)).toHaveLength(1);
});

test("docbank evidence beside another kind sends both on the close", async () => {
  const link = docbankLink({ kata });
  fault.refuse = args => link.before(args);
  const a = lead();
  const parent = await a.plan(["Mixed evidence"]);
  await ok(a, "done", { task: "Mixed evidence", message: MESSAGE, evidence: ["test:bun test x", "docbank:/a.pdf"] });
  const types = (await cited(await childRef(parent, "Mixed evidence"))).map(e => e.type);
  expect(types).toContain("test");
  expect(types).toContain("attachment");
});

test("a done without docbank evidence makes no link", async () => {
  const link = docbankLink({ kata });
  fault.refuse = args => link.before(args);
  const calls = recordCalls();
  const a = lead();
  const parent = await a.plan(["Plain evidence"]);
  await ok(a, "done", { task: "Plain evidence", message: MESSAGE, evidence: EVIDENCE });
  expect(link.links).toEqual([]);
  expect(closeCalls(calls, await childRef(parent, "Plain evidence"))[0].some(arg => arg.startsWith("attachment:"))).toBe(false);
});

test("a second link that fails leaves the task open, carries Kata's code and names the first attachment; nothing is removed", async () => {
  const link = docbankLink({ kata }, { fail: s => s === "/missing.pdf" ? { code: "docbank_not_found", message: "no such Docbank file", exit: 4 } : undefined });
  fault.refuse = args => link.before(args);
  const calls = recordCalls();
  const a = lead();
  const parent = await a.plan(["Two files"]);
  const ref = await childRef(parent, "Two files");
  const done = await call(a, "done", { task: "Two files", message: MESSAGE, evidence: ["docbank:/a.pdf", "docbank:/missing.pdf"] });
  expect(done.failed).toBeTruthy();
  expect(done.text).toContain("docbank_not_found");
  expect(done.text).toContain("inside Docbank");
  expect(done.text).toContain("no such Docbank file");
  expect(done.text).toContain(`attachment:${attachmentIdOf("/a.pdf")}`);
  expect(closeCalls(calls, ref)).toEqual([]);
  expect(calls.some(args => args.includes("rm"))).toBe(false);
  expect((await show(ref)).issue.status).toBe("open");
  // The retry, with the failing file left out, reuses the first id and closes.
  await ok(a, "done", { task: "Two files", message: MESSAGE, evidence: ["docbank:/a.pdf"] });
  expect(linked(link).map(l => l.selector)).toEqual(["/a.pdf", "/missing.pdf", "/a.pdf"]);
});

test("a Docbank that is not configured refuses the done with Kata's code, and nothing else is attempted", async () => {
  const link = docbankLink({ kata }, { fail: () => ({ code: "docbank_not_configured", message: "Docbank is not configured" }) });
  fault.refuse = args => link.before(args);
  const calls = recordCalls();
  const a = lead();
  const parent = await a.plan(["No docbank"]);
  const ref = await childRef(parent, "No docbank");
  const done = await call(a, "done", { task: "No docbank", message: MESSAGE, evidence: ["docbank:/a.pdf"] });
  expect(done.failed).toBeTruthy();
  expect(done.text).toContain("docbank_not_configured");
  expect(link.links).toHaveLength(1);
  expect(closeCalls(calls, ref)).toEqual([]);
  expect((await show(ref)).issue.status).toBe("open");
});

test("a close Kata's throttle defers holds the attachment, so the replay links nothing", async () => {
  const link = docbankLink({ kata });
  let throttled = true;
  fault.refuse = args => args[0] === "close" && throttled ? siblingThrottle() : link.before(args);
  const a = lead();
  const parent = await a.plan(["Throttled report"]);
  const ref = await childRef(parent, "Throttled report");
  await ok(a, "done", { task: "Throttled report", message: MESSAGE, evidence: ["docbank:/r.pdf"] });
  expect((await show(ref)).issue.status).toBe("open");
  throttled = false;
  await later(async () => { await call(a, "view"); await a.core.tools.idle(5000); });
  expect((await show(ref)).issue.status).toBe("closed");
  expect(link.links).toHaveLength(1);
  expect((await cited(ref)).some(e => e.attachment_id === attachmentIdOf("/r.pdf"))).toBe(true);
});

test("a selector that is neither an absolute path nor a node id is refused with Kata's text and nothing is linked; an empty one is refused before any call", async () => {
  const validation = "Docbank file must be a positive node ID or an absolute path";
  const link = docbankLink({ kata }, { fail: s => /^(\/|\d+$)/.test(s) ? undefined : { code: "validation", message: validation, exit: 3 } });
  fault.refuse = args => link.before(args);
  const calls = recordCalls();
  const a = lead();
  const parent = await a.plan(["Bad selectors"]);
  const ref = await childRef(parent, "Bad selectors");
  const relative = await call(a, "done", { task: "Bad selectors", message: MESSAGE, evidence: ["docbank:report.pdf"] });
  expect(relative.failed).toBeTruthy();
  expect(relative.text).toContain(validation);
  const empty = await call(a, "done", { task: "Bad selectors", message: MESSAGE, evidence: ["docbank:"] });
  expect(empty.failed).toBeTruthy();
  expect(empty.text).toContain("docbank:");
  expect(link.links).toHaveLength(1);
  expect(closeCalls(calls, ref)).toEqual([]);
  expect((await show(ref)).issue.status).toBe("open");
});

test("a link that moves the issue's revision once closes with the revision read after it; a second writer in between refuses and names the attachment", async () => {
  const link = docbankLink({ kata });
  let raced = false;
  fault.refuse = async args => {
    const answer = await link.before(args);
    if (raced && answer) await kata(["meta", "set", args[args.indexOf("link") + 1]!, "someone.else", "edited", "--json"]);
    return answer;
  };
  const a = lead();
  const parent = await a.plan(["Moving revision", "Raced revision"]);
  const [first, second] = [await childRef(parent, "Moving revision"), await childRef(parent, "Raced revision")];
  await ok(a, "done", { task: "Moving revision", message: MESSAGE, evidence: ["docbank:/a.pdf"] });
  expect((await show(first)).issue.status).toBe("closed");
  raced = true;
  const refused = await call(a, "done", { task: "Raced revision", message: MESSAGE, evidence: ["docbank:/b.pdf"] });
  expect(refused.failed).toBeTruthy();
  expect(refused.text).toContain(`attachment:${attachmentIdOf("/b.pdf")}`);
  expect((await show(second)).issue.status).toBe("open");
});

test("Kata unreachable during the link fails the done with nothing saved; once it answers, the same done links and closes", async () => {
  const link = docbankLink({ kata });
  let offline = false;
  fault.refuse = args => offline && args[0] === "docbank" ? daemonUnavailable() : link.before(args);
  const calls = recordCalls();
  const a = lead();
  const parent = await a.plan(["Link during an outage"]);
  const ref = await childRef(parent, "Link during an outage");
  offline = true;
  const failed = await call(a, "done", { task: "Link during an outage", message: MESSAGE, evidence: ["docbank:/r.pdf"] });
  expect(failed.failed).toBeTruthy();
  expect(closeCalls(calls, ref)).toEqual([]);
  expect((await show(ref)).issue.status).toBe("open");
  offline = false;
  await ok(a, "done", { task: "Link during an outage", message: MESSAGE, evidence: ["docbank:/r.pdf"] });
  expect((await show(ref)).issue.status).toBe("closed");
  expect((await cited(ref)).some(e => e.attachment_id === attachmentIdOf("/r.pdf"))).toBe(true);
});

test("a done whose docbank file the close cannot cite is refused before anything is linked or closed", async () => {
  const link = docbankLink({ kata });
  fault.refuse = args => link.before(args);
  const calls = recordCalls();
  const a = lead();
  const parent = planParent(await ok(a, "init", { list: [{ phase: "Audit", items: ["Audit with a file", "Audit of another"] }] }));
  const ref = await childRef(parent, "Audit with a file");
  for (const [other, params] of [
    ["no-change-audit", { task: "Audit with a file" }],
    ["no-change-audit", { phase: "Audit" }],
    ["duplicate-of", { task: "Audit with a file" }],
    ["superseded-by", { task: "Audit with a file" }],
  ] as const) {
    const done = await call(a, "done", { ...params, message: MESSAGE, evidence: [`${other}:the config already had the value`, "docbank:/audit.pdf"] });
    expect(done.failed).toBeTruthy();
    expect(done.text).toContain(other);
    expect(done.text).toContain("docbank:");
  }
  expect(link.links).toEqual([]);
  expect(closeCalls(calls, ref)).toEqual([]);
  expect((await show(ref)).issue.status).toBe("open");
});

test("an audit done with a docbank file on a blocked item is refused before anything is linked, and the item stays blocked", async () => {
  const link = docbankLink({ kata });
  fault.refuse = args => link.before(args);
  const calls = recordCalls();
  const a = lead();
  const parent = await a.plan(["Blocked audit"]);
  const ref = await childRef(parent, "Blocked audit");
  await ok(a, "block", { task: "Blocked audit", reason: "Waiting on a review of the first part." });
  const before = (await show(ref)).issue;
  const done = await call(a, "done", { task: "Blocked audit", message: MESSAGE, evidence: ["no-change-audit:the config already had the value", "docbank:/audit.pdf"] });
  expect(done.failed).toBeTruthy();
  expect(done.text).toContain("no-change-audit");
  expect(link.links).toEqual([]);
  expect(closeCalls(calls, ref)).toEqual([]);
  expect((await show(ref)).issue).toEqual(before);
});

test("an audit done with a docbank file is refused on a ticket item and on a local plan before anything is linked", async () => {
  const link = docbankLink({ kata });
  fault.refuse = args => link.before(args);
  const evidence = ["no-change-audit:the config already had the value", "docbank:/audit.pdf"];
  await kata(["projects", "create", "Claim App", "--json"]);
  const ticket = await ticketRef("Audited ticket", { project: "Claim App" });
  const a = lead();
  await ok(a, "init", { items: [`${ticket}: check it`, `${ticket}: check it again`] });
  const onTicket = await call(a, "done", { task: `${ticket}: check it`, message: MESSAGE, evidence });
  expect(onTicket.failed).toBeTruthy();
  const b = lead();
  fault.unreachable = () => true;
  await ok(b, "init", { items: ["Local audit"] });
  const local = await call(b, "done", { task: "Local audit", message: MESSAGE, evidence });
  fault.unreachable = undefined;
  expect(local.failed).toBeTruthy();
  expect(link.links).toEqual([]);
  expect((await show(ticket)).issue.status).toBe("open");
});

test("a done refused for lack of confirmation after linking a docbank file reads as sentences with one full stop each; the user's /todo done gets the shell close line", async () => {
  const link = docbankLink({ kata });
  const refused = { code: 5, stdout: "", stderr: `${JSON.stringify({ error: { kind: "conflict", code: "confirmation_required", message: "verify.required=true requires confirmed evidence", exit_code: 5 } })}\n` };
  fault.refuse = args => args[0] === "close" ? refused : link.before(args);
  const a = lead();
  await a.plan(["Linked then refused", "Linked then refused by hand"]);
  const model = await call(a, "done", { task: "Linked then refused", message: MESSAGE, evidence: ["docbank:/r.pdf"] });
  expect(model.failed).toBeTruthy();
  expect(model.text).toContain("evidence confirmed:c:<claim>. The task stays open");
  expect(model.text).toMatch(/already linked .* reuses it\./);
  expect(model.text).not.toContain("..");
  expect(new ConfirmationRequired("p#1", undefined as any, linkedKeptNote(["attachment:x"], "p#1")).message).not.toContain("..");
  const user = await a.core.todo.command(a.ctx, "done Linked then refused by hand");
  expect(user.text).toContain("--confirmed c:<claim>");
});

test("the same docbank file cited for two tasks is linked once to each task's issue; a failing second link leaves the first task closed", async () => {
  let links = 0;
  const link = docbankLink({ kata });
  fault.refuse = args => {
    const answer = link.before(args);
    if (args[0] !== "docbank") return answer;
    return ++links === 2 ? { code: 1, stdout: "", stderr: JSON.stringify({ error: { kind: "internal", code: "docbank_unavailable", message: "Docbank did not answer", exit_code: 1 } }) + "\n" } : answer;
  };
  const a = lead();
  const parent = await a.plan(["First report", "Second report"]);
  const [first, second] = [await childRef(parent, "First report"), await childRef(parent, "Second report")];
  await ok(a, "done", { task: "First report", message: MESSAGE, evidence: ["docbank:/shared.pdf"] });
  const refused = await call(a, "done", { task: "Second report", message: MESSAGE, evidence: ["docbank:/shared.pdf"] });
  expect(refused.failed).toBeTruthy();
  expect(refused.text).toContain("docbank_unavailable");
  expect(linked(link).map(l => l.issue)).toEqual([first.split("#").pop()!, second.split("#").pop()!]);
  expect((await show(first)).issue.status).toBe("closed");
  expect((await show(second)).issue.status).toBe("open");
});

/** The Kata calls the lead's core makes, by verb and target, since `watch` began. */
function watched() {
  const calls: string[][] = [];
  fault.holding = async args => { calls.push(args); };
  const shows = (...refs: string[]) => calls.filter(args => args[0] === "show" && refs.some(r => args.some(a => a === r || a.endsWith(`#${r}`)))).length;
  return { calls, shows };
}

test("block, unblock, done and rm of an open plan task read no task beyond the claim's own re-read; an op reads the plan parent once, and again only when it closed a task", async () => {
  const a = lead();
  const parent = await a.plan(["Read once alpha", "Read once beta", "Read once gamma", "Read once delta"]);
  const refs = new Map<string, string>();
  for (const title of ["Read once alpha", "Read once beta", "Read once gamma", "Read once delta"]) refs.set(title, (await childRef(parent, title)).split("#")[1]);
  const w = watched();
  const reads = async (op: string, params: Record<string, unknown>, title: string) => {
    const before = w.calls.length;
    await ok(a, op, params);
    const since = w.calls.slice(before);
    const shows = (ref: string) => since.filter(args => args[0] === "show" && args.some(x => x === ref || x.endsWith(`#${ref}`))).length;
    return { parent: shows(parent.split("#")[1]), task: shows(refs.get(title)!) };
  };
  expect(await reads("start", { task: "Read once alpha" }, "Read once alpha")).toMatchObject({ parent: 1 });
  expect(await reads("block", { task: "Read once alpha", reason: "Waiting on a review of the first part." }, "Read once alpha")).toEqual({ parent: 1, task: 0 });
  expect(await reads("unblock", { task: "Read once alpha" }, "Read once alpha")).toEqual({ parent: 1, task: 0 });
  // A step of an older plan has no owner. Its claim is read back once (it has no revision guard); the ownership check before it reads nothing.
  await kata(["unassign", refs.get("Read once beta")!, "--json"]);
  expect((await reads("start", { task: "Read once beta" }, "Read once beta")).task).toBe(1);
  expect(await reads("done", { task: "Read once beta", message: MESSAGE, evidence: EVIDENCE }, "Read once beta")).toEqual({ parent: 2, task: 0 });
  expect(await reads("drop", { task: "Read once delta" }, "Read once delta")).toEqual({ parent: 2, task: 0 });
  expect(await reads("rm", { task: "Read once gamma" }, "Read once gamma")).toEqual({ parent: 2, task: 0 });
  const gamma = (await show(await childRef(parent, "Read once gamma"))).issue;
  expect(gamma.status).toBe("closed");
  expect(gamma.metadata["todo.removed"]).toBe(true);
});

test("init that replaces a plan checks the tasks it touches from the parent's own read, and append adds its new tasks with one read of the parent", async () => {
  const a = lead();
  const parent = await a.plan(["Reread alpha", "Reread beta"]);
  const refs = [await childRef(parent, "Reread alpha"), await childRef(parent, "Reread beta")].map(r => r.split("#")[1]);
  const w = watched();
  await ok(a, "init", { items: ["Reread alpha", "Reread gamma"], replace: true });
  expect(w.shows(...refs)).toBe(0);
  const before = w.shows(parent.split("#")[1]);
  await ok(a, "append", { items: ["Reread delta"] });
  expect(w.shows(parent.split("#")[1]) - before).toBe(1);
});

/** Another writer changes `ref` just before the core's next write after it has loaded the plan: the row the core holds for it is stale from then on. */
function staleAfterLoad(ref: () => string, then?: (args: string[]) => ReturnType<NonNullable<typeof fault.refuse>>) {
  let armed = false, seen = 0;
  fault.refuse = args => then?.(args);
  fault.holding = async args => {
    if (armed && ++seen === 2) { armed = false; await kata(["meta", "set", ref(), "zz.note", "changed by another writer", "--json"]); }
    void args;
  };
  return { arm: () => { armed = true; seen = 0; } };
}

test("a start that sends another task back stops on a task another writer changed since the plan was read, and the other task stays in progress", async () => {
  const a = lead();
  const parent = await a.plan(["Stale alpha", "Stale beta"]);
  const beta = await childRef(parent, "Stale beta"), alpha = await childRef(parent, "Stale alpha");
  const stale = staleAfterLoad(() => beta);
  await ok(a, "start", { task: "Stale alpha" });
  stale.arm();
  const out = await call(a, "start", { task: "Stale beta" });
  expect(out.failed).toBeTruthy();
  expect(out.text).toContain("changed since the task was selected");
  expect((await show(alpha)).issue.metadata["todo.status"]).toBe("in_progress");
  expect((await show(beta)).issue.metadata["todo.status"]).toBe("pending");
});

test("a done that links Docbank files stops on a task another writer changed since the plan was read, before it links anything", async () => {
  const link = docbankLink({ kata });
  const a = lead();
  const parent = await a.plan(["Stale report"]);
  const ref = await childRef(parent, "Stale report");
  const stale = staleAfterLoad(() => ref, args => link.before(args));
  await ok(a, "start", { task: "Stale report" });
  stale.arm();
  const out = await call(a, "done", { task: "Stale report", message: MESSAGE, evidence: ["docbank:/reports/stale.pdf"] });
  expect(out.failed).toBeTruthy();
  expect(out.text).toContain("changed since the task was selected");
  expect(link.links).toHaveLength(0);
});

// What the lead's shell ran since a task started, as the core records it from a tool result.
const SEEN = "Kata: seen since this task started: ";
const ran = (a: Lead, command: string, output = "", options: { isError?: boolean; background?: boolean } = {}) =>
  a.core.tools.result(a.ctx, { shell: { command, cwd: a.ctx.cwd, background: options.background }, isError: options.isError ?? false, content: [{ type: "text", text: output }] });
const bareDone = (a: Lead, task: string) => call(a, "done", { task, message: MESSAGE, evidence: [] });
const seenLine = (text: string) => text.split("\n").find(line => line.startsWith("Kata: seen"));

test("a refused done names the passing test and commit the lead's shell ran since the task started; evidence given closes with no suggestion", async () => {
  const a = lead();
  await a.plan(["Task A", "Task B"]);
  await ok(a, "start", { task: "Task A" });
  expect(seenLine((await bareDone(a, "Task A")).text)).toBeUndefined();
  await ran(a, "bun test");
  await ran(a, "git add . && git commit -m x", "[main abc1234] x\n 1 file changed");
  const refused = await bareDone(a, "Task A");
  expect(refused.failed).toBeTruthy();
  expect(refused.text).toContain("evidence");
  expect(seenLine(refused.text)).toStartWith(SEEN);
  expect(seenLine(refused.text)).toContain("test:bun test (exit 0)");
  expect(seenLine(refused.text)).toContain("commit:abc1234");
  const closed = await ok(a, "done", { task: "Task A", message: MESSAGE, evidence: EVIDENCE });
  expect(closed.text).not.toContain(SEEN);
});

test("a test that failed, a backgrounded one and a failed commit are not listed; calls before the task's latest start are not either", async () => {
  const a = lead();
  await a.plan(["Task A", "Task B"]);
  await ran(a, "npm test");
  await ok(a, "start", { task: "Task B" });
  expect(seenLine((await bareDone(a, "Task B")).text)).toBeUndefined();
  await ran(a, "bun test", "", { isError: true });
  await ran(a, "npm test", "", { background: true });
  await ran(a, "git commit -m x", "nothing to commit, working tree clean", { isError: true });
  expect(seenLine((await bareDone(a, "Task B")).text)).toBeUndefined();
  await ran(a, "git commit -m x", "[main aaa1111] x");
  await ok(a, "start", { task: "Task B" });
  expect(seenLine((await bareDone(a, "Task B")).text)).toContain("commit:aaa1111");
});

test("the list names at most the shown number of tests and of commits, newest first, a repeated command once", async () => {
  const a = lead();
  await a.plan(["Task A"]);
  await ok(a, "start", { task: "Task A" });
  const tests = ["bun test", "npm test", "pnpm test", "yarn test", "yarn test", "go test"];
  for (const command of tests) await ran(a, command);
  const shas = ["1111111", "2222222", "3333333", "4444444"];
  for (const sha of shas) await ran(a, "git commit -m x", `[main ${sha}] x`);
  const line = seenLine((await bareDone(a, "Task A")).text)!;
  const named = (kind: string) => [...line.matchAll(new RegExp(`${kind}:([^,.]+?)(?: \\(exit 0\\))?(?=[,.]|$)`, "g"))].map(m => m[1]);
  expect(named("test")).toEqual(["go test", "yarn test", "pnpm test"].slice(0, LIMITS.seenShown));
  expect(named("commit")).toEqual(["4444444", "3333333", "2222222"].slice(0, LIMITS.seenShown));
});

test("a stop reminds of open tasks at most the limit, only after progress and not after a question; a person's prompt starts the count again", async () => {
  const a = lead();
  await a.plan(["Reminded task"]);
  const stop = (last?: string) => a.core.session.stop(a.ctx, last ? [{ role: "assistant", content: [{ type: "text", text: last }] }] : []);
  const progress = () => ran(a, "true");
  expect(await stop()).toContain("Reminded task");
  expect(await stop()).toBeUndefined();
  await progress();
  expect(await stop("Which file did you mean?")).toBeUndefined();
  for (let reminded = 1; reminded < LIMITS.maxReminders; reminded++) {
    expect(await stop()).toContain("Reminded task");
    await progress();
  }
  expect(await stop()).toBeUndefined();
  a.core.session.input();
  expect(await stop()).toContain("Reminded task");
});

const phased = (a: Lead, ...lists: [string, string[]][]) => ok(a, "init", { list: lists.map(([phase, items]) => ({ phase, items })) });
const stopped = async (a: Lead) => await a.core.session.stop(a.ctx, []) ?? "";

test("a stop with a blocked phase and a phase that waits on it reminds of nothing and counts no reminder", async () => {
  const a = lead();
  await phased(a, ["Build", ["Sign the artifacts"]], ["Publish", ["Publish the release"]]);
  await ok(a, "block", { task: "Sign the artifacts", reason: "Waiting for signed artifacts" });
  expect(await stopped(a)).toBe("");
  await ok(a, "unblock", { task: "Sign the artifacts" });
  await ran(a, "true");
  const reminder = await stopped(a);
  expect(reminder).toContain("(reminder 1/3)");
  expect(reminder).toContain("Sign the artifacts");
  expect(reminder).not.toContain("Publish the release");
});

test("a stop lists a pending task again once the task it waits on is closed or dropped, and one in progress whatever blocks it", async () => {
  const a = lead();
  await phased(a, ["A", ["Gate closed", "Gate dropped"]], ["B", ["Started early", "Waiting behind"]]);
  await ok(a, "start", { task: "Started early" });
  const first = await stopped(a);
  for (const listed of ["Gate closed", "Gate dropped", "Started early"]) expect(first).toContain(listed);
  expect(first).not.toContain("Waiting behind");
  await ok(a, "done", { task: "Gate closed", message: MESSAGE, evidence: EVIDENCE });
  await ran(a, "true");
  expect(await stopped(a)).not.toContain("Waiting behind");
  await ok(a, "drop", { task: "Gate dropped", message: "Not needed any more because the work moved elsewhere." });
  await ran(a, "true");
  expect(await stopped(a)).toContain("Waiting behind");
});

test("a stop leaves out a task blocked by an open issue outside the plan until that issue closes, and keeps one marked someday or scheduled ahead", async () => {
  const gate = await ticketRef("Gate outside the plan");
  const a = lead();
  // The first item is started by the init, and a task in progress is listed whatever blocks it: the two under test stay pending.
  const parent = await a.plan(["Started by the init", "Behind the gate", "Parked for someday", "Scheduled ahead"]);
  await kata(["schedule", await childRef(parent, "Scheduled ahead"), "2099-01-01", "--json"]);
  await kata(["edit", await childRef(parent, "Behind the gate"), "--blocked-by", gate, "--json"]);
  await kata(["meta", "set", await childRef(parent, "Parked for someday"), "someday", "true", "--json-value", "--json"]);
  const held = await stopped(a);
  expect(held).toContain("Parked for someday");
  expect(held).toContain("Scheduled ahead");
  expect(held).not.toContain("Behind the gate");
  await kata(["close", gate, "--done", "--message", "Opened the gate and checked it from end to end.", "--test", "setup", "--json"]);
  await ran(a, "true");
  expect(await stopped(a)).toContain("Behind the gate");
});

test("a stop lists the next phase while a finished task's close only waits out the sibling throttle", async () => {
  const a = lead();
  await phased(a, ["A", ["Throttled finish"]], ["B", ["After the throttle"]]);
  fault.throttled = args => args[0] === "close";
  await call(a, "done", { task: "Throttled finish", message: MESSAGE, evidence: EVIDENCE });
  await ran(a, "true");
  const reminder = await stopped(a);
  expect(reminder).toContain("After the throttle");
  expect(reminder).not.toContain("Throttled finish");
  const refs = await a.core.todo.remind(a.ctx, [{ content: "After the throttle", status: "pending" }]);
  expect(refs).toContain("After the throttle");
});

test("a stop leaves out a task that waits on one parked on its PR or held by a subagent", async () => {
  const parked = lead();
  await phased(parked, ["A", ["Parked on its PR"]], ["B", ["Behind the PR"]]);
  await ok(parked, "block", { task: "Parked on its PR", reason: "review", evidence: ["pr:https://github.com/acme/widgets/pull/1"] });
  expect(await stopped(parked)).toBe("");
  const delegating = lead();
  await phased(delegating, ["A", ["Build the sigma widget"]], ["B", ["Behind the subagent"]]);
  await delegating.delegates.apply(delegating.started("sigma", "Build the sigma widget"));
  expect(await stopped(delegating)).toBe("");
});

test("the refs added to a host's own reminder leave out a pending item that waits on an open task", async () => {
  const a = lead();
  await phased(a, ["A", ["Native first"]], ["B", ["Native second"]]);
  const remind = (first: string, second: string) => a.core.todo.remind(a.ctx, [{ content: "Native first", status: first }, { content: "Native second", status: second }]);
  const waiting = await remind("pending", "pending");
  expect(waiting).toContain("Native first");
  expect(waiting).not.toContain("Native second");
  expect(await remind("pending", "in_progress")).toContain("Native second");
  expect(await remind("completed", "pending")).toBeUndefined();
});

test("a task closed, reopened and closed again with the same Docbank file links the current version, not the id of the earlier close", async () => {
  const link = docbankLink({ kata });
  fault.refuse = args => link.before(args);
  const a = lead();
  const parent = await a.plan(["Revised report", "Keep the plan open"]);
  const ref = await childRef(parent, "Revised report");
  const done = () => ok(a, "done", { task: "Revised report", message: MESSAGE, evidence: ["docbank:/reports/revised.pdf"] });
  await done();
  await kata(["reopen", ref, "--json"]);
  await done();
  expect(link.links).toHaveLength(2);
  expect((await show(ref)).issue.status).toBe("closed");
});

test("a block's message is the reason when no reason is given", async () => {
  const a = lead();
  const parent = await a.plan(["Wait for the vendor"]);
  await ok(a, "block", { task: "Wait for the vendor", message: "Waiting on the vendor's reply." });
  expect((await show(await childRef(parent, "Wait for the vendor"))).issue.metadata["work.attention_msg"]).toBe("Waiting on the vendor's reply.");
});

test("a ticket in a project registered mid-session is worked, not copied, and keeps that reading after a rename", async () => {
  const a = lead();
  await a.plan(["Before the project"]);
  await kata(["projects", "create", "Late App", "--json"]);
  const ref = await ticketRef("Fix the late bug", { project: "Late App" });
  await ok(a, "append", { items: [`${ref}: fix it (${ref})`] });
  await ok(a, "start", { task: `${ref} fix it` });
  expect((await show(ref)).issue.status).toBe("open");
  expect((await show(ref)).issue.metadata["todo.status"]).toBeDefined();
  await kata(["projects", "rename", "Late App", "Renamed App", "--json"]);
  const b = await resume(a);
  const view = await ok(b, "append", { items: [`${ref}: fix it`] });
  expect((view.view?.phases ?? []).flatMap(p => p.tasks).filter(task => task.content.endsWith("fix it"))).toHaveLength(1);
});

test("a claim of a ticket in a project the session never listed binds the plan", async () => {
  const a = lead();
  await a.core.session.start(a.ctx);
  await kata(["projects", "create", "Claim App", "--json"]);
  const ref = await ticketRef("Claimed work", { project: "Claim App" });
  await kata(["claim", ref, "--json"]);
  // Kata's claim writes no teammate, and a lead that has one adopts only an issue that names it.
  await kata(["meta", "set", ref, "teammate", "lead-mate", "--json"]);
  await a.core.tools.result(a.ctx, { shell: { command: `kata claim '${ref}'`, cwd: a.ctx.cwd }, content: `OK claim ${ref}`, details: { exitCode: 0 } });
  await a.core.tools.idle(5000);
  expect(await a.plan(["Sub step"])).toBe(ref);
});

test("an item whose project name cannot be checked is refused by name and creates nothing", async () => {
  const a = lead();
  const parent = await a.plan(["Listed first"]);
  fault.refuse = args => args[0] === "projects" && args[1] === "list" ? { code: 1, stdout: "", stderr: "list refused" } : undefined;
  const result = await call(a, "append", { items: ["Unchecked App#ab12: fix it"] });
  expect(result.failed).toBeTruthy();
  expect(result.text).toContain("Unchecked App#ab12");
  expect((await show(parent)).children.map((c: any) => c.title)).toEqual(["Listed first"]);
});

// Only the project list cannot be read: every probe answers.
const listUnreachable = () => { fault.refuse = args => args[0] === "projects" && args[1] === "list" ? daemonUnavailable() : undefined; };
const issuesNamed = async (text: string) => (await kata(["list", "--all", "--status", "all", "--json"])).issues.filter((i: any) => i.title.includes(text));

test("an append under a parent makes no issue of a step it could not read", async () => {
  const a = lead();
  const parent = await a.plan(["Own step"]);
  listUnreachable();
  const result = await call(a, "append", { items: ["Claim App#ab12: fix it"] });
  expect(result.failed).toBeTruthy();
  expect((await show(parent)).children.map((c: any) => c.title)).toEqual(["Own step"]);
});

test("a ticket item of several lines does not title the automatic parent", async () => {
  await kata(["projects", "create", "Claim App", "--json"]);
  const ref = await ticketRef("Titled elsewhere", { project: "Claim App" });
  const parent = await lead().plan([`${ref}: fix it\nsee the log`, "Write docs"]);
  expect((await show(parent)).issue.title).toBe("Todo plan: Write docs");
});

test("a body for an item that is a ticket once the local plan is replayed is refused", async () => {
  await kata(["projects", "create", "Claim App", "--json"]);
  const ref = await ticketRef("Bodiless", { project: "Claim App" });
  const b = lead();
  fault.unreachable = () => true;
  await ok(b, "init", { items: ["Local step"] });
  fault.unreachable = undefined;
  const result = await call(b, "append", { items: [`${ref}: fix it`], body: "Lost otherwise" });
  expect(result.failed).toBeTruthy();
  expect(result.text).toContain("ticket item");
});

test("a spawn's task line that cannot be read makes no issue", async () => {
  const a = lead();
  await a.plan(["Own step"]);
  fault.refuse = args => args[0] === "projects" && args[1] === "list" ? internalFailure("list refused") : undefined;
  await a.delegates.apply(a.started("nu", "Kata task: Claim App#ef56: fix it"));
  expect(await issuesNamed("Claim App#ef56")).toHaveLength(0);
});

test("a replay keeps the local plan when a step still cannot be read", async () => {
  const a = lead();
  fault.unreachable = () => true;
  await ok(a, "init", { items: ["Claim App#cd34: fix it"] });
  fault.unreachable = undefined;
  listUnreachable();
  const result = await call(a, "append", { items: ["Later step"] });
  expect(result.failed).toBeTruthy();
  expect(await issuesNamed("Claim App#cd34")).toHaveLength(0);
});

test("a first plan makes no parent for a step it could not read", async () => {
  const a = lead();
  await a.core.session.start(a.ctx);
  listUnreachable();
  const result = await call(a, "init", { items: ["Claim App#ab12: fix it"] });
  expect(result.failed).toBeTruthy();
  expect(result.text).toContain("Claim App#ab12");
  fault.refuse = undefined;
  expect((await a.view()).view?.parent).toBeUndefined();
});

test("a claim kept beside the plan is a ref the guard knows", async () => {
  const a = lead();
  await a.plan(["Own step"]);
  await kata(["projects", "create", "Claim App", "--json"]);
  const ref = await ticketRef("Claimed beside", { project: "Claim App" });
  await a.core.tools.result(a.ctx, { shell: { command: `kata claim '${ref}'`, cwd: a.ctx.cwd }, content: `OK claim ${ref}`, details: { exitCode: 0 } });
  await a.core.tools.idle(5000);
  expect(await a.core.tools.refGuard(a.ctx, { shell: { command: `git commit -m "fix ${ref}"`, cwd: a.ctx.cwd } })).toContain(ref);
});

test("a step taken as plain while Kata was down is its ticket at the replay", async () => {
  // The project takes its name only after the local plan is made, so nothing in this process can have listed it.
  await kata(["projects", "create", "Replay Source", "--json"]);
  const made = await ticketRef("Fix while down", { project: "Replay Source" });
  const ref = `Replay App#${made.split("#")[1]}`;
  const a = lead();
  fault.unreachable = () => true;
  await ok(a, "init", { items: [`${ref}: fix it`, "Plain step"] });
  fault.unreachable = undefined;
  await kata(["projects", "rename", "Replay Source", "Replay App", "--json"]);
  const view = await a.view();
  expect((await show(view.view!.parent!)).children.map((c: any) => c.title)).toEqual(["Plain step"]);
  expect((view.view?.phases ?? []).flatMap(p => p.tasks).map(task => task.content)).toContain(`${ref}: fix it`);
});

test("a resumed session refuses a project name it listed before and Kata no longer does", async () => {
  await kata(["projects", "create", "Late App", "--json"]);
  const a = lead();
  await a.plan(["Before the rename"]);
  // An unknown name reads the list, which lists the project no item of the plan uses.
  await ok(a, "append", { items: ["Unchecked App#ab12: note it"] });
  await kata(["projects", "rename", "Late App", "Replay Source", "--json"]);
  const b = await resume(a);
  const result = await call(b, "append", { items: ["Late App#ab12: fix it"] });
  expect(result.failed).toBeTruthy();
  expect(result.text).toContain('Kata lists no project "Late App"');
});

const titles = (result: Awaited<ReturnType<typeof call>>) => (result.view?.phases ?? []).flatMap(p => p.tasks).map(task => task.content);

test("an init or append with both list and items is refused before any Kata call", async () => {
  const calls = recordCalls();
  const a = lead();
  const list = [{ phase: "Release", items: ["Release step"] }];
  for (const op of ["init", "append"]) {
    const result = await call(a, op, { list, items: ["Write the parser"] });
    expect(result.failed).toBeTruthy();
    expect(result.text).toContain("`list`");
    expect(result.text).toContain("`items`");
  }
  expect(calls).toEqual([]);
});

test("an empty list or empty items beside the other counts as absent", async () => {
  expect(titles(await ok(lead(), "init", { list: [{ phase: "Release", items: ["Release step"] }], items: [] }))).toEqual(["Release step"]);
  const b = lead();
  expect(titles(await ok(b, "init", { list: [], items: ["Flat step"] }))).toEqual(["Flat step"]);
  expect(titles(await ok(b, "append", { list: [], items: ["Added step"] }))).toEqual(["Flat step", "Added step"]);
});
