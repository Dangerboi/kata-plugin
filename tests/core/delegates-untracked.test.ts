import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { delegatesFixture } from "./delegates-fixture";
import { fakeKata } from "../support/fake-kata";
import { kataStore, MESSAGE, MISSING_ID, START_BUDGET, startDaemon } from "../support/kata-fixture";
import { testKataMeets } from "../support/kata-version";
import { notInitialized } from "../support/kata-errors";
import type { Delegates } from "../../core/delegates";
import { asksLeaveOpen, refusesLeaveOpen } from "../../core/delegate-text";
import { untrackedDelegateContext, waitingDelegateContext } from "../../core/delegate-context";
import { delegateKeys, sessionParentKeys } from "../../core/model";
const DELEGATE = delegateKeys("omp"), SESSION = sessionParentKeys("omp");

// Untracked delegates and reports: an untracked delegate's report on the plan parent, its follow-ups, and the report posted under its teammate.
// Against Kata 0.27.0 and later these run on `fakeKata()`, in memory, and the last two tests hold the fake's answers equal to the
// real binary's, so a later release that answers differently fails there. Against an older Kata, every test runs on the real binary.
// A report comment is "Report from subagent <name>[ (note)]:\n\n<text>"; its heading is pinned in the first test only.
const texts = (comments: { body: string }[]) => comments.map(c => c.body.replace(/^Report from subagent [^\n]*:\n\n/, ""));
// The line names the delegate, what it did, its issue and the comment of its finding: the issue's ref and the comment's handle suffix.
function expectFinding(lines: string[], name: string, ref: string, comment: { handle?: string }) {
  expect(lines).toHaveLength(1);
  expect(lines[0]).toContain(`${name} reported on ${ref}`);
  expect(lines[0]).not.toContain("finished");
  expect(lines[0]).toEndWith(`${ref}:${comment.handle!.replace(/^c:/, "")}`);
}

const faked = testKataMeets("0.27.0");
const fake = faked ? fakeKata() : undefined;
const fakeSide = delegatesFixture({ launch: fake?.launch });
const { kata, show, commentsOf, sessionParents, closesOf, labels, fault, lead, childRef, ticketRef, resume, closeByDelegate, reportsOf, requestsFor, savedDelegates } = fakeSide;
const real = faked ? delegatesFixture() : undefined;
// The core logs a failed call and goes on, so a call the fake lacks fails here: after its test, or after a later one or the last when background work sent it.
const nothingUnsupported = () => { expect(fake?.unsupported.splice(0) ?? []).toEqual([]); };
afterEach(nothingUnsupported);
afterAll(nothingUnsupported);

test("an untracked delegate that exits with a report leaves it as a comment on the plan parent, under its teammate, and makes no issue", async () => {
  const a = lead(); const parent = await a.plan(["Build the rho widget"]);
  const before = (await show(parent)).children.length;
  await a.delegates.apply(a.started("rho-scout", "Survey the unrelated build system"));
  await a.delegates.apply({ type: "reported", id: "rho-scout", text: "The build system is plain make, with no generated files." });
  await a.delegates.apply({ type: "exited", id: "rho-scout", outcome: "completed" });
  const view = await show(parent);
  expect(view.children).toHaveLength(before);
  expect(view.issue.status).toBe("open");
  expect((view.comments ?? []).filter((c: any) => c.body.startsWith("Report from subagent")).map((c: any) => [c.teammate, c.body])).toEqual([
    ["mate-rho-scout", "Report from subagent rho-scout:\n\nThe build system is plain make, with no generated files."],
  ]);
  expect(labels(view)).not.toContain("needs-review");
  expect(await closesOf(parent)).toEqual([]);
});

test("a lead with no plan gets an automatic parent for an untracked delegate's report, which closes as wontfix with the report on it when the session ends", async () => {
  const a = lead(); await a.view();
  await a.scout("sigma-scout", "core, docs, plugins, scripts and tests.");
  const [parent] = await sessionParents("omp", a.id, true);
  expect(parent.metadata[SESSION.auto]).toBe(true);
  const view = await show(parent.qualified_id);
  expect(view.children ?? []).toEqual([]);
  expect(view.issue.status).toBe("open");
  expect(texts(await reportsOf(parent.qualified_id))).toEqual(["core, docs, plugins, scripts and tests."]);
  await a.core.session.shutdown(a.ctx);
  const ended = await show(parent.qualified_id);
  expect(ended.issue).toMatchObject({ status: "closed", closed_reason: "wontfix" });
  expect((await closesOf(parent.qualified_id))[0].payload.message).toContain("held no proven work");
  expect(labels(ended)).not.toContain("needs-review");
  expect((await reportsOf(parent.qualified_id)).map(c => c.body)).toHaveLength(1);
});

test("an explicit parent takes the report, and no automatic parent is made beside it", async () => {
  const explicit = await ticketRef("Explicit epic");
  process.env.KATA_REF = explicit;
  const a = lead(); await a.view();
  await a.scout("tau-scout", "Nothing unusual in the layout.");
  expect((await show(explicit)).children ?? []).toEqual([]);
  expect(texts(await reportsOf(explicit))).toEqual(["Nothing unusual in the layout."]);
  expect(await sessionParents("omp", a.id, true)).toEqual([]);
  expect((await show(explicit)).issue.status).toBe("open");
});

test("a report whose comment failed is posted by the next settle, once", async () => {
  const a = lead(); const parent = await a.plan(["Build the upsilon widget"]);
  fault.failing = args => args[0] === "comment";
  await a.scout("upsilon-scout", "The layout is flat.");
  expect(await reportsOf(parent)).toEqual([]);
  fault.failing = undefined;
  await a.core.session.stop(a.ctx, []);
  expect(texts(await reportsOf(parent))).toEqual(["The layout is flat."]);
});

test("a follow-up of an untracked delegate posts its new report on the parent its first run used, even one that repeats the first", async () => {
  const a = lead(); const parent = await a.plan(["Build the phi widget"]);
  await a.scout("phi-scout", "The layout is flat.");
  await a.delegates.apply(a.started("phi-scout", "List the top-level directories of the repository"));
  await a.delegates.apply({ type: "reported", id: "phi-scout", text: "The layout is flat." });
  await a.delegates.apply({ type: "exited", id: "phi-scout", outcome: "completed" });
  const reports = await reportsOf(parent);
  expect(texts(reports)).toEqual(["The layout is flat.", "The layout is flat."]);
  expect(reports[1].body).toContain("after a follow-up");
  expect(a.core.session.owes()).toBe(false);
});

test("a lead resumed before a follow-up's report reached the parent posts it from the saved record", async () => {
  const a = lead(); const parent = await a.plan(["Build the psi widget"]);
  await a.scout("psi-scout", "First pass.");
  await a.delegates.apply(a.started("psi-scout", "List the top-level directories of the repository"));
  await a.delegates.apply({ type: "reported", id: "psi-scout", text: "Second pass: two more folders." });
  fault.failing = args => args[0] === "comment";
  await a.delegates.apply({ type: "exited", id: "psi-scout", outcome: "completed" });
  fault.failing = undefined;
  const b = await resume(a);
  await b.view();
  const reports = await reportsOf(parent);
  expect(texts(reports)).toEqual(["First pass.", "Second pass: two more folders."]);
  expect(reports[1].body).toContain("after a follow-up");
});

test("an untracked delegate whose run left no report keeps its untracked note, and a follow-up's report goes on the plan parent", async () => {
  const a = lead(); const parent = await a.plan(["Build the chi widget"]);
  const delegate = a.delegate("chi-scout");
  await a.delegates.apply(a.started("chi-scout", "Survey the unrelated build system"));
  await a.delegates.apply({ type: "exited", id: "chi-scout", outcome: "completed" });
  expect(await reportsOf(parent)).toEqual([]);
  expect(await delegate.assignment()).toContain("no Kata issue");
  expect(await delegate.unassigned()).toContain("matched no plan item or ticket");
  await a.delegates.apply(a.started("chi-scout", "Survey the unrelated build system"));
  await a.delegates.apply({ type: "reported", id: "chi-scout", text: "Second pass: it is plain make." });
  await a.delegates.apply({ type: "exited", id: "chi-scout", outcome: "completed" });
  expect(texts(await reportsOf(parent))).toEqual(["Second pass: it is plain make."]);
});

test("a delegate handed back without a comment of its own gets its latest report posted under its teammate", async () => {
  const a = lead(); const parent = await a.plan(["Build the lambda gadget", "Lead step"]);
  const ref = await childRef(parent, "Build the lambda gadget");
  await a.delegates.apply(a.started("lambda", "Build the lambda gadget"));
  await a.delegates.apply({ type: "ranTool", id: "lambda" });
  await a.delegates.apply({ type: "reported", id: "lambda", text: "Starting on the gadget." });
  await a.delegates.apply({ type: "reported", id: "lambda", text: "Wrote the gadget; its tests fail on the parser, which still needs work." });
  await a.delegates.apply({ type: "exited", id: "lambda", outcome: "completed" });
  const reports = await reportsOf(ref);
  expect(reports).toHaveLength(1);
  expect(reports[0].body).toContain("its tests fail on the parser");
  expect(reports[0].body).not.toContain("Starting on the gadget");
  expect(reports[0].teammate).toBe("mate-lambda");
  expect((await commentsOf(ref)).join("\n")).toContain("completed without closing its Kata issue");
});

test("a delegate told to leave its issue open hands it back with its report alone; another delegate gets the full hand back", async () => {
  const a = lead(); const parent = await a.plan(["Build the nu gadget", "Build the pi gadget", "Lead step"]);
  const nu = await childRef(parent, "Build the nu gadget"), pi = await childRef(parent, "Build the pi gadget");
  await a.delegates.apply(a.started("nu", "Build the nu gadget. Leave the  Kata issue open; I close it after my own checks."));
  await a.delegates.apply(a.started("pi", "Build the pi gadget"));
  for (const id of ["nu", "pi"]) {
    await a.delegates.apply({ type: "ranTool", id });
    await a.delegates.apply({ type: "reported", id, text: `The ${id} gadget is built; its tests still fail.` });
    await a.delegates.apply({ type: "exited", id, outcome: "completed" });
  }
  const quiet = await show(nu), loud = await show(pi);
  expect(quiet.issue.metadata["work.attention"]).not.toBe("needs-human");
  expect(labels(quiet)).not.toContain("needs-review");
  expect(await requestsFor(nu)).toBe(0);
  expect((await reportsOf(nu)).map(c => c.body).join("\n")).toContain("The nu gadget is built");
  expect((await commentsOf(nu)).join("\n")).not.toContain("without closing its Kata issue");
  expect(quiet.issue.metadata[DELEGATE.subagent]).toBeUndefined();
  expect(loud.issue.metadata["work.attention"]).toBe("needs-human");
  expect(labels(loud)).toContain("needs-review");
  expect(await requestsFor(pi)).toBeGreaterThan(0);
  expect((await commentsOf(pi)).join("\n")).toContain("without closing its Kata issue");
});

const exitsOpen = async (a: ReturnType<typeof lead>, name: string, text: string, outcome: "completed" | "failed" = "completed", extra: Parameters<ReturnType<typeof lead>["started"]>[2] = {}) => {
  await a.delegates.apply(a.started(name, text, extra));
  await a.delegates.apply({ type: "ranTool", id: name });
  await a.delegates.apply({ type: "exited", id: name, outcome });
};
const raised = async (ref: string) => {
  const view = await show(ref);
  return { flagged: view.issue.metadata["work.attention"] === "needs-human", labeled: labels(view).includes("needs-review"), requests: await requestsFor(ref) };
};

test("a delegate told to leave its issue open by the context its batch shares hands it back quietly", async () => {
  const a = lead(); const parent = await a.plan(["Build the tau gadget", "Lead step"]);
  const ref = await childRef(parent, "Build the tau gadget");
  await exitsOpen(a, "tau", "Build the tau gadget", "completed", { context: "Every delegate here must leave the Kata issue open." });
  expect(await raised(ref)).toEqual({ flagged: false, labeled: false, requests: 0 });
});

test("a delegate whose task text says the plural 'leave the Kata issues open' in any case and spacing is handed back quietly", async () => {
  const a = lead(); const parent = await a.plan(["Build the phi gadget", "Lead step"]);
  const ref = await childRef(parent, "Build the phi gadget");
  await exitsOpen(a, "phi", "Build the phi gadget. LEAVE  the\tKata   ISSUES open.");
  expect(await raised(ref)).toEqual({ flagged: false, labeled: false, requests: 0 });
});

test("the leave-open phrase reads with every, any or all for 'the', and a negation before it still refuses", () => {
  for (const phrase of ["leave every Kata issue open", "leave any Kata issues open", "Leave all Kata issues open", "leave all the Kata issues open", "leave all of the Kata issues open"]) {
    expect([asksLeaveOpen(phrase), refusesLeaveOpen(phrase)], phrase).toEqual([true, false]);
    const negated = `Do not ${phrase}.`;
    expect([asksLeaveOpen(negated), refusesLeaveOpen(negated)], negated).toEqual([false, true]);
  }
  for (const phrase of ["leave no Kata issue open", "leave none of the Kata issues open"]) expect(asksLeaveOpen(phrase), phrase).toBe(false);
});

test("the leave-open phrase asks only as an instruction, not under a condition or in a question", () => {
  for (const text of ["If you leave any Kata issue open, say why.", "When you leave the Kata issue open, comment.", "Do not stop unless you leave the Kata issue open.", "Should you leave the Kata issue open, say why.", "If they leave all Kata issues open, ask.",
    "If you must leave the Kata issue open, say why.", "If you need to leave the Kata issue open, say why.", "When you have to leave the Kata issue open, comment.", "If you do leave the Kata issue open, say why.", "If we want to leave the Kata issue open, ask.",
    "Should we leave the Kata issue open?", "Can you leave the Kata issue open (for now)?"]) expect(asksLeaveOpen(text), text).toBe(false);
  for (const text of ["If the tests fail, leave the Kata issue open.", "You should leave the Kata issue open.", "Leave the Kata issue open. Is that clear?", "Leave the Kata issue open and check a.ts.",
    "Report back when done and leave the Kata issue open.", "Comment when finished and leave the Kata issue open.", "If tests fail leave the Kata issue open."])
    expect(asksLeaveOpen(text), text).toBe(true);
});

test("a subagent with an inbox that may not edit issues is told in the same sentence that it may clear a request", () => {
  for (const text of [untrackedDelegateContext("u", "kata", "tm", { inbox: "me/tm" }), waitingDelegateContext("w", "demo#ab12", "kata", "tm", "me/tm")])
    expect(text.split(". ").find(sentence => /do not .*claim/i.test(sentence)), text).toContain("clearing a request in your inbox is allowed");
  expect(untrackedDelegateContext("u", "kata", "tm")).not.toContain("inbox");
});

test("a plural 'leave the Kata issues open' behind a negation is a refusal", async () => {
  const a = lead(); const parent = await a.plan(["Build the chi gadget", "Lead step"]);
  const ref = await childRef(parent, "Build the chi gadget");
  await exitsOpen(a, "chi", "Build the chi gadget. Do not leave the Kata issues open.");
  expect(await raised(ref)).toMatchObject({ flagged: true, labeled: true });
  expect(await requestsFor(ref)).toBeGreaterThan(0);
});

for (const [index, [name, text]] of [["do not", "Do not leave the Kata issue open; close it once it is verified."], ["don't", "Don't leave the Kata issue open."], ["never", "Never leave the Kata issue open."], ["must not, emphasised", "You must **not** ever leave the Kata issue open."], ["should not", "You should not leave the Kata issue open."], ["quoted", 'Do not "leave the Kata issue open".'], ["never, ever", "Never, ever leave the Kata issue open."], ["bracketed ever", "Do not (ever) leave the Kata issue open."], ["not to", "Be careful not to leave the Kata issue open."], ["not to ever", "Be careful not to ever leave the Kata issue open."], ["not ever to", "Be careful not ever to leave the Kata issue open."], ["cannot", "You cannot leave the Kata issue open."], ["don't ever", "Please don't ever leave the Kata issue open."]].entries()) test(`a delegate whose text says ${name} leave the issue open gets the full hand back`, async () => {
  const a = lead(); const parent = await a.plan([`Build the upsilon ${index} gadget`, "Lead step"]);
  const ref = await childRef(parent, `Build the upsilon ${index} gadget`);
  await exitsOpen(a, `upsilon${index}`, `Build the upsilon ${index} gadget. ${text}`);
  expect(await raised(ref)).toMatchObject({ flagged: true, labeled: true });
  expect(await requestsFor(ref)).toBeGreaterThan(0);
});

test("a refusal in the task's own text wins over a batch context that asks, and one text that says both is refused", async () => {
  const a = lead(); const parent = await a.plan(["Build the eta gadget", "Build the theta gadget", "Lead step"]);
  const eta = await childRef(parent, "Build the eta gadget"), theta = await childRef(parent, "Build the theta gadget");
  await exitsOpen(a, "eta", "Build the eta gadget. Do not leave the Kata issue open.", "completed", { context: "Leave the Kata issue open." });
  await exitsOpen(a, "theta", "Build the theta gadget. Leave the Kata issue open. On second thought, do not leave the Kata issue open.");
  for (const ref of [eta, theta]) {
    expect(await raised(ref)).toMatchObject({ flagged: true, labeled: true });
    expect(await requestsFor(ref)).toBeGreaterThan(0);
  }
});

test("a delegate told to leave its issue open that failed gets the full hand back", async () => {
  const a = lead(); const parent = await a.plan(["Build the phi gadget", "Lead step"]);
  const ref = await childRef(parent, "Build the phi gadget");
  await exitsOpen(a, "phi", "Build the phi gadget. Leave the Kata issue open.", "failed");
  expect(await raised(ref)).toMatchObject({ flagged: true, labeled: true });
  expect(await requestsFor(ref)).toBeGreaterThan(0);
});

for (const [index, text] of ["Do not touch the parser. Leave the Kata issue open.", "Do not merge it, leave the Kata issue open.", "Never mind the tests, leave the Kata issue open.", "Don't forget to leave the Kata issue open.", "Do not\nleave the Kata issue open.", "Do NOT: leave the Kata issue open.", "If not, leave the Kata issue open.", "Whether it passes or not, leave the Kata issue open.", "You can't \u2014 leave the Kata issue open."].entries()) test(`a text with a negation that is not right before the phrase still asks to leave the issue open (${index})`, async () => {
  const a = lead(); const parent = await a.plan([`Build the rho${index} gadget`, "Lead step"]);
  const ref = await childRef(parent, `Build the rho${index} gadget`);
  await exitsOpen(a, `rho${index}`, `Build the rho${index} gadget. ${text}`);
  expect(await raised(ref)).toEqual({ flagged: false, labeled: false, requests: 0 });
});

test("a follow-up sets the leave-open flag when it says the phrase, keeps it when it does not, and clears it when it negates the phrase", async () => {
  const a = lead(); const parent = await a.plan(["Build the kappa gadget", "Lead step"]);
  const ref = await childRef(parent, "Build the kappa gadget");
  const run = async (text: string) => {
    await a.delegates.apply(a.started("kappa", text));
    await a.delegates.apply({ type: "ranTool", id: "kappa" });
    await a.delegates.apply({ type: "exited", id: "kappa", outcome: "completed" });
    return (await raised(ref)).flagged;
  };
  expect(await run("Build the kappa gadget")).toBe(true);
  expect(await run("Keep going on the kappa gadget. Leave the Kata issue open.")).toBe(false);
  expect(await run("One more pass, please.")).toBe(false);
  expect(await run("Now do not leave the Kata issue open.")).toBe(true);
});

test("a lead resumed before a quiet settle finished still hands the delegate back quietly", async () => {
  const a = lead(); const parent = await a.plan(["Build the chi2 gadget", "Lead step"]);
  const ref = await childRef(parent, "Build the chi2 gadget");
  fault.failing = args => args[0] === "meta" && args[3] === DELEGATE.status;
  await exitsOpen(a, "chi2", "Build the chi2 gadget. Leave the Kata issue open.");
  fault.failing = undefined;
  const b = await resume(a);
  await b.view();
  expect(await raised(ref)).toEqual({ flagged: false, labeled: false, requests: 0 });
  expect((await show(ref)).issue.metadata[DELEGATE.subagent]).toBeUndefined();
});

test("a delegate that closed its issue gets its report posted only when it left no comment of its own", async () => {
  const a = lead(); const parent = await a.plan(["Build the mu gadget", "Build the xi gadget", "Lead step"]);
  const mu = await childRef(parent, "Build the mu gadget"), xi = await childRef(parent, "Build the xi gadget");
  await a.delegates.apply(a.started("mu", "Build the mu gadget"));
  await a.delegates.apply(a.started("xi", "Build the xi gadget"));
  await kata(["comment", xi, "--body", "Built the xi gadget; its tests pass.", "--teammate", "mate-xi", "--json"]);
  for (const [id, ref] of [["mu", mu], ["xi", xi]]) {
    await closeByDelegate(ref, `mate-${id}`);
    await a.delegates.apply({ type: "reported", id, text: `The ${id} gadget is built and verified.` });
    await a.delegates.apply({ type: "exited", id, outcome: "completed" });
  }
  expect(texts(await reportsOf(mu))).toEqual(["The mu gadget is built and verified."]);
  expect(await reportsOf(xi)).toHaveLength(0);
});

test("a report whose post failed is retried on the parent it was first sent to, even when the resumed session names another", async () => {
  const explicit = await ticketRef("Omega epic");
  const a = lead(); await a.view();
  fault.failing = args => args[0] === "comment";
  await a.scout("omega-scout", "The layout is flat.");
  fault.failing = undefined;
  const [auto] = await sessionParents("omp", a.id, true);
  process.env.KATA_REF = explicit;
  const b = await resume(a);
  await b.view();
  await b.core.session.stop(b.ctx, []);
  expect(texts(await reportsOf(auto.qualified_id))).toEqual(["The layout is flat."]);
  expect(await reportsOf(explicit)).toEqual([]);
});

test("an untracked delegate whose report went on the plan parent is named with the parent and the report's handle, and a follow-up's new report is named again", async () => {
  const a = lead(); const parent = await a.plan(["Build the fe1 widget", "Lead step", "Lead step two"]);
  const lines = async (task: string) => ((await a.core.todo.apply(a.ctx, "start", { task })).text as string).split("\n").filter(line => line.includes("its finding is"));
  await a.scout("fe1-scout", "The layout is flat.");
  const [first] = await reportsOf(parent);
  expectFinding(await lines("Lead step"), "fe1-scout", parent, first);
  await a.scout("fe1-scout", "A second look: still flat.");
  const newest = (await reportsOf(parent)).at(-1)!;
  expect(newest.body).toContain("A second look");
  expectFinding(await lines("Lead step two"), "fe1-scout", parent, newest);
});

test("an untracked delegate's follow-up report is a reply to its earlier report on the plan parent", async () => {
  const a = lead(); const parent = await a.plan(["Build the fe2 widget", "Lead step"]);
  await a.scout("fe2-scout", "The layout is flat.");
  const [first] = await reportsOf(parent);
  await a.scout("fe2-scout", "A second look: still flat.");
  const newest = (await reportsOf(parent)).at(-1)! as any;
  expect(newest.body).toContain("A second look");
  expect(newest.reply_to_uid).toBe((first as any).uid);
  expect((first as any).reply_to_uid).toBeUndefined();
});

// The untracked line: the lead's next todo result says a delegate ran untracked and which open plan item its text most resembles.
const untrackedLines = async (a: ReturnType<typeof lead>, task: string, op: "start" | "view" = "start") => {
  const result = (await a.core.todo.apply(a.ctx, op, op === "view" ? {} : { task })).text as string;
  return result.split("\n").filter(line => line.includes("ran untracked"));
};
// The line that guesses no item: it says the text named none and carries no "It looks like" guess.
const expectGeneric = (line: string) => { expect(line).toContain("ran untracked"); expect(line).not.toContain("It looks like"); };
const runs = async (a: ReturnType<typeof lead>, name: string, text: string) => {
  await a.delegates.apply(a.started(name, text));
  await a.delegates.apply({ type: "exited", id: name, outcome: "completed" });
};

test("a delegate whose text names no item but resembles one is told to the lead once, after it exits, naming the item and its ref", async () => {
  const a = lead(); const parent = await a.plan(["Build the sigma widget", "Lead step", "Lead step two", "Lead step three"]);
  const ref = await childRef(parent, "Build the sigma widget");
  await a.delegates.apply(a.started("sg1", "Please build a sigma widget with extra layout"));
  expect(await untrackedLines(a, "Lead step")).toEqual([]);
  await a.delegates.apply({ type: "exited", id: "sg1", outcome: "completed" });
  const shown = await untrackedLines(a, "Lead step two", "view");
  expect(shown).toHaveLength(1);
  expect(shown[0]).toContain("sg1 ran untracked");
  expect(shown[0]).toContain(`"Build the sigma widget" (${ref})`);
  expect(await untrackedLines(a, "Lead step two")).toEqual([]);
  expect(await untrackedLines(a, "Lead step three")).toEqual([]);
});

test("a delegate whose text names the plan parent, by its ref or its quoted title, is untracked without a line or a guess, and its report goes on the parent", async () => {
  const a = lead(); const parent = await a.plan(["Build the sigma widget", "Lead step"]);
  const title = (await show(parent)).issue.title as string;
  await runs(a, "by-ref", `Research the sigma widget layout for ${parent} and report back`);
  await runs(a, "by-title", `Research the sigma widget layout for the plan "${title}" and report back`);
  expect(await untrackedLines(a, "Lead step")).toEqual([]);
  await a.delegates.apply(a.started("by-ref-2", `Research for ${parent}`));
  await a.delegates.apply({ type: "reported", id: "by-ref-2", text: "Nothing odd." });
  await a.delegates.apply({ type: "exited", id: "by-ref-2", outcome: "completed" });
  expect(texts(await reportsOf(parent))).toEqual(["Nothing odd."]);
});

test("a delegate naming a plan parent whose project name the ref grammar cannot read is not told it named nothing", async () => {
  const other = `é${Date.now()}`;
  await kata(["projects", "create", other, "--json"]);
  const parent = `${other}#${(await kata(["create", "Odd project epic", "--project", other, "--json"])).issue.short_id}`;
  process.env.KATA_REF = parent;
  const a = lead(); await a.plan(["Build the sigma widget", "Lead step"]);
  await runs(a, "odd-parent", `Research the layout for ${parent} and report back`);
  expect(await untrackedLines(a, "Lead step")).toEqual([]);
});

test("a delegate naming a plan parent in an unreadable project by its full id is not told it named nothing", async () => {
  const other = `é${Date.now()}`;
  await kata(["projects", "create", other, "--json"]);
  const created = (await kata(["create", "Odd project epic", "--project", other, "--json"])).issue;
  const parent = `${other}#${created.short_id}`;
  process.env.KATA_REF = parent;
  const a = lead(); await a.plan(["Build the sigma widget", "Lead step"]);
  await runs(a, "odd-parent-full", `Research the layout for ${other}#${String(created.uid).toLowerCase()} and report back`);
  expect(await untrackedLines(a, "Lead step")).toEqual([]);
});

test("a failing project lookup does not make a prompt naming the plan parent by its ref look unnamed", async () => {
  const first = lead(); const parent = await first.plan(["Build the sigma widget", "Lead step"]);
  const a = await resume(first);
  // One refused read drops the cached project list, so the next lookup asks Kata again and fails.
  fault.refuse = args => args[0] === "show" ? notInitialized() : undefined;
  await a.view();
  fault.refuse = undefined;
  fault.failing = args => args[0] === "projects";
  const lines: string[] = [];
  await a.view();
  await a.delegates.apply(a.started("by-ref-fault", `Research the sigma widget layout for ${parent} and report back`));
  lines.push(...await untrackedLines(a, "Lead step"));
  await a.delegates.apply({ type: "exited", id: "by-ref-fault", outcome: "completed" });
  lines.push(...await untrackedLines(a, "Lead step", "view"));
  expect(lines).toEqual([]);
});

test("a tie, or one shared word, gets the generic line", async () => {
  const a = lead(); await a.plan(["Fix parser tests", "Fix parser docs", "Tidy the widget", "Lead step"]);
  await runs(a, "tie", "fix the parser");
  await runs(a, "one", "Look at widget");
  const lines = await untrackedLines(a, "Lead step");
  expect(lines).toHaveLength(2);
  for (const line of lines) expectGeneric(line);
});

test("a delegate that exited before its spawn was read, a blank text and an empty plan get no line", async () => {
  const a = lead(); await a.view();
  await runs(a, "noplan", "Survey the unrelated build system");
  await a.plan(["Build the sigma widget", "Lead step"]);
  await a.delegates.apply(a.started("blank", "   "));
  await a.delegates.apply({ type: "exited", id: "blank", outcome: "completed" });
  expect(await untrackedLines(a, "Lead step")).toEqual([]);
});

test("a delegate matched to an item, or refused for naming two, gets no line", async () => {
  const a = lead(); await a.plan(["Build the rho widget", "Build the pi widget", "Lead step", "Lead step two"]);
  await runs(a, "tracked", "Build the rho widget");
  await runs(a, "two", "Build the rho widget and Build the pi widget");
  expect(await untrackedLines(a, "Lead step")).toEqual([]);
});

test("an item a live delegate holds is never the match", async () => {
  const a = lead(); await a.plan(["Build the sigma widget docs page", "Lead step", "Lead step two"]);
  await a.delegates.apply(a.started("held", "Build the sigma widget docs page"));
  await runs(a, "second", "Write sigma widget docs page text");
  const lines = await untrackedLines(a, "Lead step");
  expect(lines).toHaveLength(1);
  expectGeneric(lines[0]);
});

test("an item another session started is never the match", async () => {
  const a = lead(); const parent = await a.plan(["Build the sigma widget docs page", "Lead step", "Lead step two"]);
  const ref = await childRef(parent, "Build the sigma widget docs page");
  await kata(["meta", "set", ref, "todo.status", JSON.stringify("in_progress"), "--json-value", "--json"]);
  await kata(["meta", "set", ref, "todo.session", JSON.stringify("another-lead-session"), "--json-value", "--json"]);
  await a.view();
  await runs(a, "other", "Write sigma widget docs page text");
  const lines = await untrackedLines(a, "Lead step");
  expect(lines).toHaveLength(1);
  expectGeneric(lines[0]);
});

test("an item closed before the line is built is not named", async () => {
  const a = lead(); const parent = await a.plan(["Build the sigma widget docs page", "Lead step", "Lead step two"]);
  const ref = await childRef(parent, "Build the sigma widget docs page");
  await runs(a, "late", "Write sigma widget docs page text");
  await kata(["close", ref, "--wontfix", "--message", "no longer needed: the docs page was dropped from the plan before it was built", "--json"]);
  await a.core.todo.command(a.ctx, "");
  const lines = await untrackedLines(a, "Lead step");
  expect(lines).toHaveLength(1);
  expectGeneric(lines[0]);
});

test("a delegate with a finding gets the finding line before the untracked lines, and two delegates get a line each", async () => {
  const a = lead(); await a.plan(["Build the omega widget", "Fix the lambda parser", "Lead step"]);
  await a.scout("om1", "The layout is flat.");
  await a.delegates.apply(a.started("om2", "Please fix lambda parser quickly"));
  await a.delegates.apply({ type: "exited", id: "om2", outcome: "completed" });
  const text = (await a.core.todo.apply(a.ctx, "start", { task: "Lead step" })).text as string;
  const lines = text.split("\n").filter(line => line.includes("its finding is") || line.includes("ran untracked"));
  expect(lines).toHaveLength(3);
  expect(lines[0]).toContain("om1 reported on");
  expect(lines[1]).toContain("om1 ran untracked");
  expectGeneric(lines[1]);
  expect(lines[2]).toContain("om2 ran untracked");
  expect(lines[2]).toContain('It looks like "Fix the lambda parser"');
});

test("a resumed lead does not tell the line again; one that never told it does", async () => {
  const a = lead(); await a.plan(["Build the sigma widget", "Lead step", "Lead step two"]);
  await a.delegates.apply(a.started("rs2", "Please build a sigma widget with extra layout"));
  await a.delegates.apply({ type: "reported", id: "rs2", text: "Built it." });
  await a.delegates.apply({ type: "exited", id: "rs2", outcome: "completed" });
  const b = await resume(a);
  expect(await untrackedLines(b, "Lead step")).toEqual([expect.stringContaining("subagent rs2 ran untracked")]);
  const c = await resume(b);
  expect(await untrackedLines(c, "Lead step two")).toEqual([]);
});

test("a report that repeats an earlier one after a newer finding is posted as a reply to the newer finding", async () => {
  const a = lead(); const parent = await a.plan(["Build the mu widget"]);
  await a.scout("mu-scout", "First pass.");
  await a.scout("mu-scout", "Done.");
  await a.scout("mu-scout", "Something else.");
  await a.scout("mu-scout", "Done.");
  expect((await reportsOf(parent)).map(c => c.body.split("\n\n")[1])).toEqual(["First pass.", "Done.", "Something else.", "Done."]);
  expect(a.core.session.owes()).toBe(false);
});

test("a ticket item a live delegate holds is not named as the item an untracked delegate resembles", async () => {
  const ticket = await ticketRef("Lambda parser ticket");
  const a = lead(); await a.plan([`${ticket}: Fix the lambda parser`, "Lead step"]);
  await a.delegates.apply(a.started("tk-held", `Work on ${ticket}`));
  await runs(a, "tk-second", "Please fix lambda parser quickly");
  const lines = await untrackedLines(a, "Lead step");
  expect(lines).toHaveLength(1);
  expectGeneric(lines[0]);
});

test("an untracked delegate that exited with no report is still told as untracked after a reload, and is no longer saved once told", async () => {
  const a = lead(); await a.plan(["Build the sigma widget", "Lead step"]);
  await runs(a, "silent", "Please build a sigma widget with extra layout");
  const b = await resume(a);
  expect(await untrackedLines(b, "Lead step")).toEqual([expect.stringContaining("subagent silent ran untracked")]);
  // Told, it has nothing left to resume: a later resume does not take its older saved record back.
  await b.view();
  const c = await resume(b);
  expect(c.delegates.agent("silent")).toBeUndefined();
  expect(await untrackedLines(c, "Lead step")).toEqual([]);
});

for (const leaveOpen of [false, true]) {
  const phrase = leaveOpen ? " Leave the Kata issue open." : "";
  test(`a delegate naming a blocked plan task is not assigned it and reports on the task's issue${leaveOpen ? ", also when told to leave it open" : ""}`, async () => {
    const a = lead(); const parent = await a.plan(["Build the blk gizmo", "Lead step"]);
    const ref = await childRef(parent, "Build the blk gizmo");
    expect((await a.core.todo.apply(a.ctx, "block", { task: "Build the blk gizmo", reason: "Waiting on the vendor's reply about the blk gizmo." })).failed).toBeUndefined();
    const before = (await show(ref)).issue;
    await a.delegates.apply(a.started("blk-one", `Build the blk gizmo.${phrase}`));
    await a.delegates.apply({ type: "reported", id: "blk-one", text: "The vendor has not answered." });
    await a.delegates.apply({ type: "exited", id: "blk-one", outcome: "completed" });
    const view = await show(ref);
    const posted = await reportsOf(ref);
    expect(posted.map(c => c.teammate)).toEqual(["mate-blk-one"]);
    expect(texts(posted)).toEqual(["The vendor has not answered."]);
    expect(await reportsOf(parent)).toEqual([]);
    expect(view.issue).toMatchObject({ status: "open", owner: before.owner, metadata: before.metadata });
    const [report] = await reportsOf(ref);
    const text = (await a.core.todo.apply(a.ctx, "start", { task: "Lead step" })).text as string;
    expectFinding(text.split("\n").filter(line => line.includes("its finding is")), "blk-one", ref, report);
    // A later run of the same delegate reports on the same issue.
    await a.scout("blk-one", "A second look: still waiting.");
    expect((await reportsOf(ref)).at(-1)!.body).toContain("A second look: still waiting.");
    expect((await reportsOf(ref)).map(c => c.body)).toHaveLength(2);
    expect(await reportsOf(parent)).toEqual([]);
  });

  test(`a delegate naming a blocked ticket item is not assigned the ticket and reports on it${leaveOpen ? ", also when told to leave it open" : ""}`, async () => {
    const ticket = await ticketRef("Blocked ticket for a delegate");
    const a = lead(); const parent = await a.plan([`${ticket}: wire the blk widget`, "Lead step"]);
    expect((await a.core.todo.apply(a.ctx, "block", { task: `${ticket}: wire the blk widget`, reason: "Waiting on the vendor's reply about the blk widget." })).failed).toBeUndefined();
    const before = (await show(ticket)).issue;
    await a.delegates.apply(a.started("blk-two", `Work ${ticket}.${phrase}`));
    await a.delegates.apply({ type: "reported", id: "blk-two", text: "The vendor has not answered." });
    await a.delegates.apply({ type: "exited", id: "blk-two", outcome: "completed" });
    const view = await show(ticket);
    expect((await reportsOf(ticket)).map(c => c.teammate)).toEqual(["mate-blk-two"]);
    expect(await reportsOf(parent)).toEqual([]);
    expect(view.issue).toMatchObject({ status: "open", owner: before.owner, metadata: before.metadata });
    const text = (await a.core.todo.apply(a.ctx, "start", { task: "Lead step" })).text as string;
    expect(text).toContain(`blk-two reported on ${ticket}`);
    await a.scout("blk-two", "A second look: still waiting.");
    expect((await reportsOf(ticket)).at(-1)!.body).toContain("A second look: still waiting.");
    expect((await reportsOf(ticket)).map(c => c.body)).toHaveLength(2);
    expect(await reportsOf(parent)).toEqual([]);
  });
}

test("a blocked-item delegate whose first run left no report reports its revived run on the item", async () => {
  const a = lead(); const parent = await a.plan(["Build the blk gadget", "Lead step"]);
  const ref = await childRef(parent, "Build the blk gadget");
  expect((await a.core.todo.apply(a.ctx, "block", { task: "Build the blk gadget", reason: "Waiting on the vendor's reply about the blk gadget." })).failed).toBeUndefined();
  await a.delegates.apply(a.started("blk-quiet", "Build the blk gadget"));
  await a.delegates.apply({ type: "exited", id: "blk-quiet", outcome: "completed" });
  await a.scout("blk-quiet", "Revived, and still waiting.");
  expect(texts(await reportsOf(ref))).toEqual(["Revived, and still waiting."]);
  expect(await reportsOf(parent)).toEqual([]);
});

test("an item whose ticket is the plan parent is never offered as the item an untracked delegate resembles", async () => {
  const a = lead(); const parent = await a.plan(["Lead step"]);
  const added = await a.core.todo.apply(a.ctx, "append", { items: [`${parent}: Verify the release`] });
  expect(added.failed).toBeFalsy();
  await runs(a, "pv", "Do verify the release");
  const lines = await untrackedLines(a, "Lead step");
  expect(lines).toHaveLength(1);
  expectGeneric(lines[0]);
});

test("an untracked delegate that exited with its report unposted is saved and owed until the report posts, once, on the resumed session", async () => {
  const a = lead(); await a.view();
  fault.failing = args => args[0] === "create";
  await a.scout("phi-scout", "The layout is flat.");
  fault.failing = undefined;
  expect(await sessionParents("omp", a.id, true)).toEqual([]);
  expect(a.core.session.owes()).toBe(true);
  expect(savedDelegates(a.entries)).toMatchObject([{ id: "phi-scout", state: "untracked", exited: "completed", report: "The layout is flat." }]);
  const b = await resume(a);
  await b.view();
  const [parent] = await sessionParents("omp", a.id, true);
  expect(texts(await reportsOf(parent.qualified_id))).toEqual(["The layout is flat."]);
  expect(b.core.session.owes()).toBe(false);
  await b.core.session.stop(b.ctx, []);
  expect((await reportsOf(parent.qualified_id)).map(c => c.body)).toHaveLength(1);
});

// The core's own delegate store reads, which the host-facing `delegates` does not carry.
const inner = (a: { delegates: unknown }) => a.delegates as Delegates;

test("a deferred told mark does not mark or write back a finding that replaced the one it told", async () => {
  const a = lead(); await a.plan(["Build the tau widget"]);
  await a.scout("tau-scout", "Plain make.");
  const acks: Array<() => void> = [];
  expect(inner(a).owed([], acks).filter(n => n.kind === "finding")).toHaveLength(1);
  // A newer finding replaces the one told before the answer that carries it is set.
  const record = structuredClone(a.store.get("tau-scout")!);
  record.finding = { ...record.finding!, uid: "newer", handle: "c:newer" };
  a.store.put(record);
  for (const ack of acks) ack();
  expect(a.store.get("tau-scout")!.finding).toMatchObject({ uid: "newer" });
  expect(a.store.get("tau-scout")!.finding!.told).toBeUndefined();
  const next = inner(a).owed([]).filter(n => n.kind === "finding");
  expect(next).toHaveLength(1);
  expect(next[0]).toMatchObject({ kind: "finding", handle: "c:newer" });
});

test("a deferred left-ticket mark leaves a record whose ticket was replaced since it was taken", async () => {
  const a = lead(); await a.plan(["Build the upsilon widget"]);
  await a.scout("upsilon-scout", "Plain make.");
  const record = a.store.get("upsilon-scout")!;
  inner(a).noteLeftTicket(record, "demo#zz77", "Left ticket", true);
  const [taken] = inner(a).leftTickets();
  const replaced = structuredClone(a.store.get("upsilon-scout")!);
  a.store.put(replaced);
  inner(a).markLeadToldLeft("upsilon-scout", "demo#zz77", true, taken.entry);
  expect(inner(a).leadToldLeft("upsilon-scout", "demo#zz77")).toBe(false);
  inner(a).markLeadToldLeft("upsilon-scout", "demo#zz77", true, inner(a).leftTickets()[0].entry);
  expect(inner(a).leadToldLeft("upsilon-scout", "demo#zz77")).toBe(true);
});

test("an untracked delegate that starts again keeps the report still waiting for the plan parent, and both reports post once the parent exists", async () => {
  const a = lead(); await a.view();
  fault.failing = args => args[0] === "create";
  await a.scout("chi-scout", "The first turn's finding.");
  expect(savedDelegates(a.entries)).toMatchObject([{ id: "chi-scout", state: "untracked", exited: "completed", report: "The first turn's finding." }]);
  // The same agent runs again before the first report found a parent.
  await a.delegates.apply(a.started("chi-scout", ""));
  await a.delegates.apply({ type: "reported", id: "chi-scout", text: "The second turn's finding." });
  await a.delegates.apply({ type: "exited", id: "chi-scout", outcome: "completed" });
  fault.failing = undefined;
  const b = await resume(a);
  await b.view();
  const [parent] = await sessionParents("omp", a.id, true);
  const posted = texts(await reportsOf(parent.qualified_id)).join("\n");
  expect(posted).toContain("The first turn's finding.");
  expect(posted).toContain("The second turn's finding.");
});

test("an untracked delegate's next use after its exit keeps the report still waiting for the plan parent", async () => {
  const a = lead(); await a.view();
  fault.failing = args => args[0] === "create";
  await a.scout("psi-scout", "The first run's finding.");
  // A tool use after the exit (a host that reports no start for the next run) takes the exit back.
  await a.delegates.retryAssignment("psi-scout", { wake: false });
  await a.delegates.apply({ type: "reported", id: "psi-scout", text: "The next run's finding." });
  await a.delegates.apply({ type: "exited", id: "psi-scout", outcome: "completed" });
  fault.failing = undefined;
  const b = await resume(a);
  await b.view();
  const [parent] = await sessionParents("omp", a.id, true);
  const posted = texts(await reportsOf(parent.qualified_id)).join("\n");
  expect(posted).toContain("The first run's finding.");
  expect(posted).toContain("The next run's finding.");
});

type Fixture = ReturnType<typeof delegatesFixture>;
type Store = Pick<ReturnType<typeof kataStore>, "run" | "text" | "cwd">;

/** Replaces every id a backend made up by the order it first appeared in, so two backends' answers can be compared. */
function anonymous(value: unknown, ids: Map<string, string>): string {
  let text = JSON.stringify(value);
  for (const [id, name] of ids) {
    // A short id or a handle can spell a word ("mate"), so it counts only where a ref or a handle stands.
    if (id.length === 4) text = text.replace(new RegExp(`(?<=[#"])${id}\\b`, "g"), name);
    else if (id.length === 6) text = text.replace(new RegExp(`(?<=:)${id}\\b`, "g"), name);
    else text = text.replaceAll(id, name).replaceAll(id.toLowerCase(), name);
  }
  return text;
}

// Fields Kata sends that the fake leaves out. The core reads some of them, none for what these tests check; a test that depends on one
// needs it in the fake, and out of this list, first.
const LEFT_OUT = new Set(["agent_format", "alias", "arch", "auth", "backlinks", "built", "child_counts", "close_event_uid", "close_evidence", "commit", "content_hash", "content_revision", "created", "distribution", "event_uid", "go", "hints", "hlc_counter", "hlc_physical_ms", "hold", "idempotency_fingerprint", "instance", "label", "links", "origin_instance_uid", "os", "recipients", "reply", "source_actor", "updated_at", "verification", "web_url"]);
// The events whose payload the core or these tests read.
const READ = new Set(["issue.closed", "issue.commented", "issue.metadata_updated"]);
/** An answer with its times as minutes from now, so two runs compare. */
function comparable(value: unknown, key = ""): unknown {
  if (typeof value === "string" && /_(?:at|on)$/.test(key)) return Math.round((Date.parse(value) - Date.now()) / 60_000);
  if (Array.isArray(value)) return value.map(entry => comparable(entry));
  if (typeof value !== "object" || value === null) return value;
  return Object.fromEntries(Object.entries(value).filter(([name]) => !LEFT_OUT.has(name)).sort(([a], [b]) => a < b ? -1 : 1).map(([name, entry]) => [name, comparable(entry, name)]));
}

// The call forms the tests above send, refusals included, each answered by the store under test.
async function calls(store: Store) {
  const ids = new Map<string, string>(), seen: unknown[] = [];
  const name = (id: string, as: string) => { if (!ids.has(id)) ids.set(id, `<${as}${ids.size}>`); };
  async function call(...args: string[]) {
    const out = await store.run([args[0]!, "--json", ...args.slice(1)], store.cwd);
    if (out.code) {
      const { message: _message, hint: _hint, ...error } = JSON.parse(out.stderr.trim().split("\n").pop()!).error;
      // A look-alike's state came with Kata 0.28.0, and nothing reads it.
      for (const twin of error.data?.candidates ?? []) for (const key of ["exact_title", "labels", "metadata", "status"]) delete twin[key];
      seen.push([args, out.code, comparable(error)]);
      return undefined;
    }
    const body = JSON.parse(out.stdout);
    for (const project of [body.project, ...body.projects ?? []]) if (project?.uid) name(project.uid, "project");
    for (const issue of [body.issue, ...body.issues ?? [], ...body.children ?? []]) if (issue?.uid) { name(issue.uid, "uid"); name(issue.short_id, "id"); }
    for (const comment of [body.comment, ...body.comments ?? []]) if (comment?.uid) { name(comment.uid, "comment"); name(comment.uid.slice(-6).toLowerCase(), "handle"); }
    // The core reads an event's project from a write's answer, and the rest from the feed.
    const made = (event: any) => event && [event.type, event.project_name];
    const events = args[0] === "events" ? body.events.map((event: any) => READ.has(event.type) ? event : { ...event, payload: undefined }) : body.events?.map(made);
    // A label's own row holds who set it and when, which nothing reads.
    if (args[0] === "show") body.labels = body.labels?.map((row: any) => row.label);
    seen.push([args, comparable({ ...body, ...(events ? { events } : {}), ..."event" in body ? { event: made(body.event) } : {}, ...body.original_event ? { original_event: made(body.original_event) } : {} })]);
    return body;
  }
  const ref = async (...args: string[]) => `delegates-test#${(await call("create", ...args)).issue.short_id}`;
  const handle = async (issue: string, at: number) => `${issue}:${(await call("show", issue)).comments[at].handle.slice(2)}`;

  await store.text(["init", "--project", "delegates-test"]);
  await call("version");
  await call("whoami");
  await call("projects", "list");
  const parent = await ref("Contract parent", "--force-new", "--body", "B", "--meta", "a.session=s1", "--label", "a-session", "--idempotency-key", "p");
  const child = await ref("--idempotency-key", "c", "--parent", parent, "--project", "delegates-test", "--meta", "todo.status=pending", "--label", "kata-plan", "--", "Contract child");
  await call("create", "--idempotency-key", "c", "--parent", parent, "--", "Contract child");
  await call("create", "Contract parent", "--force-new", "--body", "B", "--meta", "a.session=s1", "--label", "a-session", "--idempotency-key", "p");
  await call("create", "--idempotency-key", "c2", "--parent", parent, "--", "Contract child");
  await ref("Contract unrelated");
  await call("create", "Contract owned", "--owner", "lead-actor", "--idempotency-key", "o");
  await ref("--parent", parent, "--", "Contract sibling");
  await call("claim", child, "--if-unowned");
  await call("claim", child, "--if-unowned");
  await call("claim", child, "--ttl", "600s");
  await call("claim", child, "--ttl", "1200s");
  await call("claim", child);
  await call("unassign", child, "--expect-owner", "someone-else");
  await call("unassign", child, "--expect-owner", "lead-actor");
  await call("unassign", child, "--expect-owner", "lead-actor");
  await call("claim", child, "--ttl", "600s");
  await call("meta", "set", child, "teammate", "mate-a", "--if-match", "1");
  await call("meta", "set", child, "teammate", "mate-a");
  await call("meta", "set", child, "teammate", "mate-a");
  await call("meta", "set", child, "todo.status", "--", "in_progress");
  await call("meta", "set", child, "work.attention", '"ok"', "--if-absent", "--json-value");
  await call("meta", "set", child, "work.attention", '"stuck"', "--if-absent", "--json-value");
  await call("meta", "set", child, "work.attention", '"stuck"', "--if-value", '"other"', "--json-value");
  await call("meta", "set", child, "work.attention", '"stuck"', "--if-value", '"ok"', "--json-value");
  await call("meta", "unset", child, "work.attention");
  await call("meta", "unset", child, "work.attention");
  await call("label", "add", child, "needs-review");
  await call("label", "add", child, "needs-review");
  await call("label", "rm", child, "needs-review");
  await call("label", "rm", child, "needs-review");
  await call("comment", child, "--body", "first", "--teammate", "mate-a", "--idempotency-key", "r1");
  await call("comment", child, "--body", "first", "--teammate", "mate-a", "--idempotency-key", "r1");
  await call("comment", child, "--body", "other body", "--teammate", "mate-a", "--idempotency-key", "r1");
  await call("comment", child, "--body", "first", "--idempotency-key", "r1");
  await call("comment", child, "--body", "same author", "--teammate", "mate-a", "--reply", await handle(child, 0));
  await call("comment", child, "--body", "other author", "--teammate", "mate-b", "--reply", await handle(child, 0));
  await call("comment", child, "--body", "no teammate", "--reply", await handle(child, 2));
  await call("comment", child, "--body", "unknown target", "--reply", `${child}:zzzzzz`);
  await call("inbox", "--for", "lead-actor/mate-a");
  await call("inbox", "--for", "lead-actor/mate-b");
  await call("notify", child, "--to", "lead-actor/lead-mate", "--message", "first request", "--no-replace");
  await call("notify", child, "--to", "lead-actor/lead-mate", "--message", "second request", "--no-replace");
  await call("inbox", "--for", "lead-actor/lead-mate");
  await call("notify", child, "--to", "lead-actor/lead-mate", "--clear", "--if-from", "someone-else");
  await call("notify", child, "--to", "lead-actor/lead-mate", "--clear", "--if-from", "lead-actor");
  await call("status", child);
  await call("show", child);
  await call("show", parent);
  await call("show", `delegates-test#${MISSING_ID}`);
  await call("show", "nowhere#zzzz");
  await call("close", parent, "--wontfix", "--message", "no longer needed: dropped from the plan before anything at all was built");
  await call("label", "add", child, "needs-review");
  await call("close", child, "--done", "--message", "d".repeat(39), "--evidence", "test:bun test fixture");
  await call("close", child, "--done", "--message", "too short", "--if-match", "1");
  await call("close", child, "--done", "--message", MESSAGE);
  await call("close", child, "--message", MESSAGE, "--evidence", "test:bun test fixture");
  await call("close", child, "--done", "--wontfix", "--message", MESSAGE);
  await call("close", child, "--wontfix", "--message", "w".repeat(59));
  await call("close", child, "--wontfix", "--message", MESSAGE, "--evidence", "test:bun test fixture");
  await call("close", child, "--done", "--message", MESSAGE, "--evidence", "test:bun test fixture", "--if-match", "1");
  await call("close", child, "--done", "--message", "Implemented this isolated fixture and verified its behavior with the regression suite.", "--evidence", "test:bun test fixture", "--teammate", "mate-a");
  await call("close", child, "--wontfix", "--message", "no longer needed: dropped from the plan before anything at all was built");
  await call("close", child, "--done", "--message", MESSAGE, "--evidence", "test:bun test fixture", "--if-match", "1");
  await call("close", child, "--done", "--message", MESSAGE, "--evidence", "test:bun test fixture", "--idempotency-key", "late");
  await call("close", child, "--done", "--message", "too short");
  await call("close", child, "--done", "--wontfix", "--message", MESSAGE);
  await call("show", child);
  await call("comment", child, "--body", "after the close");
  await call("comment", child, "--body", "a reply after the close", "--reply", await handle(child, 0));
  await call("notify", child, "--to", "lead-actor/lead-mate", "--message", "too late", "--no-replace");
  await call("close", parent, "--wontfix", "--if-match", "1", "--idempotency-key", "k", "--message", "no longer needed: dropped from the plan before anything at all was built");
  await call("list", "--status", "open", "--sort", "created", "--meta", "a.session=s1", "--label", "a-session", "--limit", "2");
  await call("list", "--status", "all", "--meta", "todo.status=pending");
  await call("list", "--limit", "1");
  await call("events", "--after", "0", "--limit", "500");
  await call("events", "--after", "3", "--limit", "4", "--all");
  await call("events", "--after", "5000", "--limit", "4", "--all");
  await call("events", "--after", "0", "--limit", "500", "--project", "delegates-test");
  await call("projects", "create", "é1");
  const guarded = await call("create", "Closed under a key", "--force-new"), again = `delegates-test#${guarded.issue.short_id}`;
  const keyed = ["close", again, "--done", "--message", MESSAGE, "--evidence", "test:bun test fixture", "--if-match", String(guarded.issue.revision), "--idempotency-key", "once"];
  await call(...keyed);
  await call(...keyed);
  const made = await call("create", "Elsewhere", "--project", "é1");
  const elsewhere = `é1#${made.issue.short_id}`;
  await call("notify", elsewhere, "--to", "lead-actor/lead-mate", "--message", "from another project", "--no-replace");
  await call("list", "--status", "all", "--project", "é1");
  // Without a project, a read covers the workspace's own.
  await call("show", elsewhere.split("#")[1]!);
  await call("list", "--status", "all");
  await call("inbox", "--for", "lead-actor/lead-mate");
  await call("events", "--after", "0", "--limit", "500");
  return anonymous(seen, ids);
}

// A store of its own: the calls name event positions and keys, so an earlier test's would count.
const contract = faked ? kataStore("contract-real", "lead-actor", {}, "delegates-test") : undefined;
beforeAll(async () => { if (contract) await startDaemon(contract); }, START_BUDGET);
afterAll(async () => { await contract?.run.end(); });

test.skipIf(!faked)("the fake Kata answers each call the delegate lifecycle sends, and its refusals, as the real binary does", async () => {
  const own = fakeKata(), store = kataStore("contract-fake", "lead-actor", {}, "delegates-test", own.launch);
  const actual = await calls(store);
  expect(own.unsupported).toEqual([]);
  expect(JSON.parse(actual)).toEqual(JSON.parse(await calls(contract!)));
});

// What the core leaves in a store after its delegates ran: an untracked report and its follow-up, a hand back, a quiet hand back, an
// assignment rolled back since its delegate ran no tool, and, for a lead with no plan, the automatic parent closed at its end.
async function lifecycle(f: Fixture) {
  const a = f.lead(); const parent = await a.plan(["Build the omicron gadget", "Build the sigma gadget", "Build the idle gadget", "Lead step"]);
  const loud = await f.childRef(parent, "Build the omicron gadget"), quiet = await f.childRef(parent, "Build the sigma gadget");
  const idle = await f.childRef(parent, "Build the idle gadget"), rest = await f.childRef(parent, "Lead step");
  await a.delegates.apply(a.started("idle", "Build the idle gadget"));
  await a.delegates.apply({ type: "exited", id: "idle", outcome: "completed" });
  await a.scout("contract-scout", "The layout is flat.");
  await a.scout("contract-scout", "A second look: still flat.");
  for (const [id, text] of [["omicron", "Build the omicron gadget"], ["sigma", "Build the sigma gadget. Leave the Kata issue open."]] as const) {
    await a.delegates.apply(a.started(id, text));
    await a.delegates.apply({ type: "ranTool", id });
    await a.delegates.apply({ type: "reported", id, text: `The ${id} gadget is built.` });
    await a.delegates.apply({ type: "exited", id, outcome: "completed" });
  }
  await a.core.todo.apply(a.ctx, "start", { task: "Lead step" });
  await a.core.session.shutdown(a.ctx);
  const b = f.lead(); await b.view();
  await b.scout("planless-scout", "Nothing unusual in the layout.");
  const [auto] = await f.sessionParents("omp", b.id, true);
  await b.core.session.shutdown(b.ctx);
  const ids = new Map([[a.id, "<lead>"], [b.id, "<planless lead>"], [auto.title, "<automatic parent>"], [f.home.replace(/home$/, ""), "<scratch>/"]]);
  const issues = [], shorts: string[] = [];
  for (const ref of [parent, loud, quiet, idle, rest, auto.qualified_id]) {
    const view = await f.show(ref);
    shorts.push(view.issue.short_id);
    ids.set(view.issue.uid, `<uid ${view.issue.title}>`).set(view.issue.short_id, `<${view.issue.title}>`);
    for (const [index, comment] of (view.comments ?? []).entries()) ids.set(comment.uid, `<comment ${view.issue.title} ${index}>`).set(comment.handle.slice(2), `<handle ${view.issue.title} ${index}>`);
    const { title, status, closed_reason, owner, revision, metadata } = view.issue;
    issues.push({ title, status, closed_reason, owner, revision, metadata: Object.fromEntries(Object.entries(metadata).sort(([x], [y]) => x < y ? -1 : 1)), labels: f.labels(view).sort(), comments: (view.comments ?? []).map((c: any) => [c.teammate, c.body, c.reply_to_uid]) });
  }
  const inbox = [];
  for (const to of ["lead-actor/lead-mate", "lead-actor/mate-omicron", "lead-actor/mate-contract-scout"]) inbox.push((await f.kata(["inbox", "--for", to, "--json"])).requests.filter((r: any) => shorts.includes(r.ref)).map((r: any) => [r.ref, r.from, r.message]));
  return anonymous({ issues, inbox }, ids);
}

test.skipIf(!faked)("the core's delegate lifecycle leaves the fake Kata as it leaves the real one", async () => {
  const actual = await lifecycle(fakeSide);
  expect(JSON.parse(actual)).toEqual(JSON.parse(await lifecycle(real!)));
});
