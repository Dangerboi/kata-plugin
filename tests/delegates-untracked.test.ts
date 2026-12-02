import { expect, test } from "bun:test";
import { NO_JOB } from "../core/kata-cli";
import { delegatesFixture } from "./delegates-fixture";

// Untracked delegates and reports: an untracked delegate's report on the plan parent, its follow-ups, and the report posted under its teammate.
const { kata, show, commentsOf, sessionParents, closesOf, labels, fault, lead, refOf, ticketRef, resume, closeByDelegate, savedDelegates, reportsOf, requestsFor } = delegatesFixture();

test("an untracked delegate that exits with a report leaves it as a comment on the plan parent, under its teammate, and makes no issue", async () => {
  const a = lead(); const parent = await a.plan(["Build the rho widget"]);
  const before = (await show(parent)).children.length;
  await a.delegates.apply(a.started("rho-scout", "Survey the unrelated build system", { agent: "scout" }), NO_JOB);
  await a.delegates.apply({ type: "reported", id: "rho-scout", text: "The build system is plain make, with no generated files." }, NO_JOB);
  await a.delegates.apply({ type: "exited", id: "rho-scout", outcome: "completed" }, NO_JOB);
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
  expect(parent.metadata["omp.auto_parent"]).toBe(true);
  const view = await show(parent.qualified_id);
  expect(view.children ?? []).toEqual([]);
  expect(view.issue.status).toBe("open");
  expect((await reportsOf(parent.qualified_id)).map(c => c.body)).toEqual(["Report from subagent sigma-scout:\n\ncore, docs, plugins, scripts and tests."]);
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
  expect((await reportsOf(explicit)).map(c => c.body)).toEqual(["Report from subagent tau-scout:\n\nNothing unusual in the layout."]);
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
  expect((await reportsOf(parent)).map(c => c.body)).toEqual(["Report from subagent upsilon-scout:\n\nThe layout is flat."]);
});

test("a follow-up of an untracked delegate posts its new report on the parent its first run used, even one that repeats the first", async () => {
  const a = lead(); const parent = await a.plan(["Build the phi widget"]);
  await a.scout("phi-scout", "The layout is flat.");
  await a.delegates.apply(a.started("phi-scout", "List the top-level directories of the repository", { agent: "scout" }), NO_JOB);
  await a.delegates.apply({ type: "reported", id: "phi-scout", text: "The layout is flat." }, NO_JOB);
  await a.delegates.apply({ type: "exited", id: "phi-scout", outcome: "completed" }, NO_JOB);
  expect((await reportsOf(parent)).map(c => c.body)).toEqual([
    "Report from subagent phi-scout:\n\nThe layout is flat.",
    "Report from subagent phi-scout (after a follow-up):\n\nThe layout is flat.",
  ]);
  expect(a.core.session.owes()).toBe(false);
});

test("a lead resumed before a follow-up's report reached the parent posts it from the saved record", async () => {
  const a = lead(); const parent = await a.plan(["Build the psi widget"]);
  await a.scout("psi-scout", "First pass.");
  await a.delegates.apply(a.started("psi-scout", "List the top-level directories of the repository", { agent: "scout" }), NO_JOB);
  await a.delegates.apply({ type: "reported", id: "psi-scout", text: "Second pass: two more folders." }, NO_JOB);
  fault.failing = args => args[0] === "comment";
  await a.delegates.apply({ type: "exited", id: "psi-scout", outcome: "completed" }, NO_JOB);
  fault.failing = undefined;
  const b = await resume(a);
  await b.view();
  expect((await reportsOf(parent)).map(c => c.body)).toEqual([
    "Report from subagent psi-scout:\n\nFirst pass.",
    "Report from subagent psi-scout (after a follow-up):\n\nSecond pass: two more folders.",
  ]);
});

test("an untracked delegate whose run left no report keeps its untracked note, and a follow-up's report goes on the plan parent", async () => {
  const a = lead(); const parent = await a.plan(["Build the chi widget"]);
  const delegate = a.delegate("chi-scout");
  await a.delegates.apply(a.started("chi-scout", "Survey the unrelated build system"), NO_JOB);
  await a.delegates.apply({ type: "exited", id: "chi-scout", outcome: "completed" }, NO_JOB);
  expect(await reportsOf(parent)).toEqual([]);
  expect(await delegate.assignment()).toContain("no Kata issue");
  expect(await delegate.unassigned()).toContain("matched no plan item or ticket");
  await a.delegates.apply(a.started("chi-scout", "Survey the unrelated build system"), NO_JOB);
  await a.delegates.apply({ type: "reported", id: "chi-scout", text: "Second pass: it is plain make." }, NO_JOB);
  await a.delegates.apply({ type: "exited", id: "chi-scout", outcome: "completed" }, NO_JOB);
  expect((await reportsOf(parent)).map(c => c.body)).toEqual(["Report from subagent chi-scout:\n\nSecond pass: it is plain make."]);
});

test("a delegate handed back without a comment of its own gets its latest report posted under its teammate", async () => {
  const a = lead(); const parent = await a.plan(["Build the lambda gadget", "Lead step"]);
  const ref = await refOf(parent, "Build the lambda gadget");
  await a.delegates.apply(a.started("lambda", "Build the lambda gadget"), NO_JOB);
  await a.delegates.apply({ type: "ranTool", id: "lambda" }, NO_JOB);
  await a.delegates.apply({ type: "reported", id: "lambda", text: "Starting on the gadget." }, NO_JOB);
  await a.delegates.apply({ type: "reported", id: "lambda", text: "Wrote the gadget; its tests fail on the parser, which still needs work." }, NO_JOB);
  await a.delegates.apply({ type: "exited", id: "lambda", outcome: "completed" }, NO_JOB);
  const reports = await reportsOf(ref);
  expect(reports).toHaveLength(1);
  expect(reports[0].body).toContain("its tests fail on the parser");
  expect(reports[0].body).not.toContain("Starting on the gadget");
  expect(reports[0].teammate).toBe("mate-lambda");
  expect((await commentsOf(ref)).join("\n")).toContain("completed without closing its Kata issue");
});

test("a delegate told to leave its issue open hands it back with its report alone; another delegate gets the full hand back", async () => {
  const a = lead(); const parent = await a.plan(["Build the nu gadget", "Build the pi gadget", "Lead step"]);
  const nu = await refOf(parent, "Build the nu gadget"), pi = await refOf(parent, "Build the pi gadget");
  await a.delegates.apply(a.started("nu", "Build the nu gadget. Leave the  Kata issue open; I close it after my own checks."), NO_JOB);
  await a.delegates.apply(a.started("pi", "Build the pi gadget"), NO_JOB);
  for (const id of ["nu", "pi"]) {
    await a.delegates.apply({ type: "ranTool", id }, NO_JOB);
    await a.delegates.apply({ type: "reported", id, text: `The ${id} gadget is built; its tests still fail.` }, NO_JOB);
    await a.delegates.apply({ type: "exited", id, outcome: "completed" }, NO_JOB);
  }
  const quiet = await show(nu), loud = await show(pi);
  expect(quiet.issue.metadata["work.attention"]).not.toBe("needs-human");
  expect(labels(quiet)).not.toContain("needs-review");
  expect(await requestsFor(nu)).toBe(0);
  expect((await reportsOf(nu)).map(c => c.body).join("\n")).toContain("The nu gadget is built");
  expect((await commentsOf(nu)).join("\n")).not.toContain("without closing its Kata issue");
  expect(quiet.issue.metadata["omp.subagent_id"]).toBeUndefined();
  expect(loud.issue.metadata["work.attention"]).toBe("needs-human");
  expect(labels(loud)).toContain("needs-review");
  expect(await requestsFor(pi)).toBeGreaterThan(0);
  expect((await commentsOf(pi)).join("\n")).toContain("without closing its Kata issue");
});

const exitsOpen = async (a: ReturnType<typeof lead>, name: string, text: string, outcome: "completed" | "failed" = "completed", extra: Parameters<ReturnType<typeof lead>["started"]>[2] = {}) => {
  await a.delegates.apply(a.started(name, text, extra), NO_JOB);
  await a.delegates.apply({ type: "ranTool", id: name }, NO_JOB);
  await a.delegates.apply({ type: "exited", id: name, outcome }, NO_JOB);
};
const raised = async (ref: string) => {
  const view = await show(ref);
  return { flagged: view.issue.metadata["work.attention"] === "needs-human", labeled: labels(view).includes("needs-review"), requests: await requestsFor(ref) };
};

test("a delegate told to leave its issue open by the context its batch shares hands it back quietly", async () => {
  const a = lead(); const parent = await a.plan(["Build the tau gadget", "Lead step"]);
  const ref = await refOf(parent, "Build the tau gadget");
  await exitsOpen(a, "tau", "Build the tau gadget", "completed", { context: "Every delegate here must leave the Kata issue open." });
  expect(await raised(ref)).toEqual({ flagged: false, labeled: false, requests: 0 });
});

test("a delegate whose task text says the plural 'leave the Kata issues open' in any case and spacing is handed back quietly", async () => {
  const a = lead(); const parent = await a.plan(["Build the phi gadget", "Lead step"]);
  const ref = await refOf(parent, "Build the phi gadget");
  await exitsOpen(a, "phi", "Build the phi gadget. LEAVE  the\tKata   ISSUES open.");
  expect(await raised(ref)).toEqual({ flagged: false, labeled: false, requests: 0 });
});

test("a plural 'leave the Kata issues open' behind a negation is a refusal", async () => {
  const a = lead(); const parent = await a.plan(["Build the chi gadget", "Lead step"]);
  const ref = await refOf(parent, "Build the chi gadget");
  await exitsOpen(a, "chi", "Build the chi gadget. Do not leave the Kata issues open.");
  expect(await raised(ref)).toMatchObject({ flagged: true, labeled: true });
  expect(await requestsFor(ref)).toBeGreaterThan(0);
});

for (const [index, [name, text]] of [["do not", "Do not leave the Kata issue open; close it once it is verified."], ["don't", "Don't leave the Kata issue open."], ["never", "Never leave the Kata issue open."], ["must not, emphasised", "You must **not** ever leave the Kata issue open."], ["should not", "You should not leave the Kata issue open."], ["quoted", 'Do not "leave the Kata issue open".'], ["never, ever", "Never, ever leave the Kata issue open."], ["bracketed ever", "Do not (ever) leave the Kata issue open."], ["not to", "Be careful not to leave the Kata issue open."], ["not to ever", "Be careful not to ever leave the Kata issue open."], ["not ever to", "Be careful not ever to leave the Kata issue open."], ["cannot", "You cannot leave the Kata issue open."], ["don't ever", "Please don't ever leave the Kata issue open."]].entries()) test(`a delegate whose text says ${name} leave the issue open gets the full hand back`, async () => {
  const a = lead(); const parent = await a.plan([`Build the upsilon ${index} gadget`, "Lead step"]);
  const ref = await refOf(parent, `Build the upsilon ${index} gadget`);
  await exitsOpen(a, `upsilon${index}`, `Build the upsilon ${index} gadget. ${text}`);
  expect(await raised(ref)).toMatchObject({ flagged: true, labeled: true });
  expect(await requestsFor(ref)).toBeGreaterThan(0);
});

test("a refusal in the task's own text wins over a batch context that asks, and one text that says both is refused", async () => {
  const a = lead(); const parent = await a.plan(["Build the eta gadget", "Build the theta gadget", "Lead step"]);
  const eta = await refOf(parent, "Build the eta gadget"), theta = await refOf(parent, "Build the theta gadget");
  await exitsOpen(a, "eta", "Build the eta gadget. Do not leave the Kata issue open.", "completed", { context: "Leave the Kata issue open." });
  await exitsOpen(a, "theta", "Build the theta gadget. Leave the Kata issue open. On second thought, do not leave the Kata issue open.");
  for (const ref of [eta, theta]) {
    expect(await raised(ref)).toMatchObject({ flagged: true, labeled: true });
    expect(await requestsFor(ref)).toBeGreaterThan(0);
  }
});

test("a delegate told to leave its issue open that failed gets the full hand back", async () => {
  const a = lead(); const parent = await a.plan(["Build the phi gadget", "Lead step"]);
  const ref = await refOf(parent, "Build the phi gadget");
  await exitsOpen(a, "phi", "Build the phi gadget. Leave the Kata issue open.", "failed");
  expect(await raised(ref)).toMatchObject({ flagged: true, labeled: true });
  expect(await requestsFor(ref)).toBeGreaterThan(0);
});

for (const [index, text] of ["Do not touch the parser. Leave the Kata issue open.", "Do not merge it, leave the Kata issue open.", "Never mind the tests, leave the Kata issue open.", "Don't forget to leave the Kata issue open.", "Do not\nleave the Kata issue open.", "Do NOT: leave the Kata issue open.", "If not, leave the Kata issue open.", "Whether it passes or not, leave the Kata issue open.", "You can't \u2014 leave the Kata issue open."].entries()) test(`a text with a negation that is not right before the phrase still asks to leave the issue open (${index})`, async () => {
  const a = lead(); const parent = await a.plan([`Build the rho${index} gadget`, "Lead step"]);
  const ref = await refOf(parent, `Build the rho${index} gadget`);
  await exitsOpen(a, `rho${index}`, `Build the rho${index} gadget. ${text}`);
  expect(await raised(ref)).toEqual({ flagged: false, labeled: false, requests: 0 });
});

test("a follow-up sets the flag when it says the phrase, keeps it when it does not, and clears it when it negates the phrase", async () => {
  const a = lead(); await a.plan(["Build the kappa gadget", "Lead step"]);
  const flag = () => savedDelegates(a.entries)?.[0]?.leaveOpen;
  const run = async (text: string) => {
    await a.delegates.apply(a.started("kappa", text), NO_JOB);
    await a.delegates.apply({ type: "ranTool", id: "kappa" }, NO_JOB);
    await a.delegates.apply({ type: "exited", id: "kappa", outcome: "completed" }, NO_JOB);
  };
  await run("Build the kappa gadget");
  expect(flag()).toBeUndefined();
  await run("Keep going on the kappa gadget. Leave the Kata issue open.");
  expect(flag()).toBe(true);
  await run("One more pass, please.");
  expect(flag()).toBe(true);
  await run("Now do not leave the Kata issue open.");
  expect(flag()).toBeUndefined();
});

test("a lead resumed before a quiet settle finished still hands the delegate back quietly", async () => {
  const a = lead(); const parent = await a.plan(["Build the chi2 gadget", "Lead step"]);
  const ref = await refOf(parent, "Build the chi2 gadget");
  fault.failing = args => args[0] === "meta" && args[3] === "omp.status";
  await exitsOpen(a, "chi2", "Build the chi2 gadget. Leave the Kata issue open.");
  fault.failing = undefined;
  expect(savedDelegates(a.entries)).toMatchObject([{ id: "chi2", leaveOpen: true, exited: "completed" }]);
  const b = await resume(a);
  await b.view();
  expect(await raised(ref)).toEqual({ flagged: false, labeled: false, requests: 0 });
  expect((await show(ref)).issue.metadata["omp.subagent_id"]).toBeUndefined();
});

test("a delegate that closed its issue gets its report posted only when it left no comment of its own", async () => {
  const a = lead(); const parent = await a.plan(["Build the mu gadget", "Build the xi gadget", "Lead step"]);
  const mu = await refOf(parent, "Build the mu gadget"), xi = await refOf(parent, "Build the xi gadget");
  await a.delegates.apply(a.started("mu", "Build the mu gadget"), NO_JOB);
  await a.delegates.apply(a.started("xi", "Build the xi gadget"), NO_JOB);
  await kata(["comment", xi, "--body", "Built the xi gadget; its tests pass.", "--teammate", "mate-xi", "--json"]);
  for (const [id, ref] of [["mu", mu], ["xi", xi]]) {
    await closeByDelegate(ref, `mate-${id}`);
    await a.delegates.apply({ type: "reported", id, text: `The ${id} gadget is built and verified.` }, NO_JOB);
    await a.delegates.apply({ type: "exited", id, outcome: "completed" }, NO_JOB);
  }
  expect((await reportsOf(mu)).map(c => c.body)).toEqual(["Report from subagent mu (it left no comment of its own):\n\nThe mu gadget is built and verified."]);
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
  try {
    const b = await resume(a);
    await b.view();
    await b.core.session.stop(b.ctx, []);
  } finally { delete process.env.KATA_REF; }
  expect((await reportsOf(auto.qualified_id)).map(c => c.body)).toEqual(["Report from subagent omega-scout:\n\nThe layout is flat."]);
  expect(await reportsOf(explicit)).toEqual([]);
});

test("a saved record an earlier version kept with a mission is taken as recorded: its report is not posted again", async () => {
  const a = lead(); const parent = await a.plan(["Build the sigma-two widget"]);
  await a.scout("legacy-scout", "Already recorded.");
  const saved = (a.entries.filter(e => e.type === "custom").at(-1)?.data) as any;
  const record = saved.delegates.find((d: any) => d.id === "legacy-scout");
  const { reportedOn, ...rest } = record;
  const old = structuredClone(saved);
  old.delegates = [{ ...rest, state: "untracked", exited: "completed", report: "Not posted a second time.", mission: reportedOn }];
  const before = (await reportsOf(parent)).length;
  const b = lead({ entries: [{ type: "custom", customType: a.entries.filter(e => e.type === "custom").at(-1)!.customType, data: old }], id: a.id });
  await b.view();
  await b.core.session.stop(b.ctx, []);
  expect((await reportsOf(parent)).length).toBe(before);
});

test("an untracked delegate whose report went on the plan parent is named with the parent and the report's handle, and a follow-up's new report is named again", async () => {
  const a = lead(); const parent = await a.plan(["Build the fe1 widget", "Lead step", "Lead step two"]);
  const lines = async (task: string) => ((await a.core.todo.apply(a.ctx, "start", { task }, NO_JOB)).content[0].text as string).split("\n").filter(line => line.includes("its finding is"));
  await a.scout("fe1-scout", "The layout is flat.");
  const [first] = await reportsOf(parent);
  expect(await lines("Lead step")).toEqual([`Kata: fe1-scout finished ${parent}; its finding is ${parent}:${first.handle!.replace(/^c:/, "")}`]);
  await a.scout("fe1-scout", "A second look: still flat.");
  const newest = (await reportsOf(parent)).at(-1)!;
  expect(newest.body).toContain("A second look");
  expect(await lines("Lead step two")).toEqual([`Kata: fe1-scout finished ${parent}; its finding is ${parent}:${newest.handle!.replace(/^c:/, "")}`]);
});
