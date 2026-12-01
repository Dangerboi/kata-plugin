import { expect, test } from "bun:test";
import { NO_JOB } from "../core/kata-cli";
import { MISSION_EVIDENCE } from "../core/model";
import { eventually } from "./kata-fixture";
import { delegatesFixture } from "./delegates-fixture";

// Delegate missions and reports: an untracked delegate's closed mission, its follow-ups, and the report posted under its teammate.
const { kata, show, reopenings, commentsOf, sessionParents, closesOf, labels, fault, lead, qref, refOf, ticketRef, resume, closeByDelegate, missionsOf, savedDelegates, reportsOf, requestsFor } = delegatesFixture();

test("an untracked delegate that exits with a report gets a closed mission under the plan parent: its task, and its report under its teammate", async () => {
  const a = lead(); const parent = await a.plan(["Build the rho widget"]);
  await a.delegates.apply(a.started("rho-scout", "Survey the unrelated build system", { agent: "scout" }), NO_JOB);
  await a.delegates.apply({ type: "reported", id: "rho-scout", text: "The build system is plain make, with no generated files." }, NO_JOB);
  await a.delegates.apply({ type: "exited", id: "rho-scout", outcome: "completed" }, NO_JOB);
  const [record] = await missionsOf(parent);
  const mission = await show(qref(record));
  expect(mission.issue).toMatchObject({ status: "closed", closed_reason: "done" });
  expect(mission.issue.metadata).toMatchObject({ "omp.mission_subagent_id": "rho-scout", "omp.mission_agent": "scout" });
  expect(mission.issue.body).toContain("Survey the unrelated build system");
  expect(mission.comments.map((c: any) => [c.teammate, c.body.includes("plain make, with no generated files")])).toEqual([["mate-rho-scout", true]]);
  expect(labels(mission)).not.toContain("needs-review");
  expect((await a.view()).content[0].text).not.toContain(mission.issue.title);
});

test("a lead with no plan parent gets an automatic parent for an untracked delegate's mission, which closes it as done", async () => {
  const a = lead(); await a.view();
  await a.scout("sigma-scout", "core, docs, plugins, scripts and tests.");
  const [parent] = await sessionParents("omp", a.id, true);
  expect(parent.metadata["omp.auto_parent"]).toBe(true);
  const view = await show(parent.qualified_id);
  expect(view.children.map((c: any) => [c.metadata["omp.mission_subagent_id"], c.status])).toEqual([["sigma-scout", "closed"]]);
  expect(view.issue).toMatchObject({ status: "closed", closed_reason: "done" });
  expect(labels(view)).not.toContain("needs-review");
});

test("a lead resumed on a closed automatic parent leaves it closed and records a new mission under a new automatic parent", async () => {
  const a = lead(); await a.view();
  await a.scout("upsilon-scout", "core, docs, plugins, scripts and tests.");
  const [old] = await sessionParents("omp", a.id, true);
  const closed = (await show(old.qualified_id)).issue;
  expect(closed).toMatchObject({ status: "closed", closed_reason: "done" });
  const b = await resume(a);
  await b.scout("phi-scout", "tests only.");
  const parents = await sessionParents("omp", a.id, true);
  expect(parents).toHaveLength(2);
  const fresh = parents.find((p: any) => p.qualified_id !== old.qualified_id);
  expect((await missionsOf(fresh.qualified_id)).map((c: any) => c.metadata["omp.mission_subagent_id"])).toEqual(["phi-scout"]);
  expect((await missionsOf(old.qualified_id)).map((c: any) => c.metadata["omp.mission_subagent_id"])).toEqual(["upsilon-scout"]);
  expect(await reopenings(old.qualified_id)).toBe(0);
  expect((await show(old.qualified_id)).issue).toMatchObject({ status: "closed", closed_reason: closed.closed_reason });
  expect((await show(fresh.qualified_id)).issue.metadata["omp.auto_parent"]).toBe(true);
});

test("an explicit parent takes the mission, and no automatic parent is made beside it", async () => {
  const explicit = await ticketRef("Explicit epic");
  process.env.KATA_REF = explicit;
  const a = lead(); await a.view();
  await a.scout("tau-scout", "Nothing unusual in the layout.");
  expect((await missionsOf(explicit)).map((c: any) => [c.metadata["omp.mission_subagent_id"], c.status])).toEqual([["tau-scout", "closed"]]);
  expect(await sessionParents("omp", a.id, true)).toEqual([]);
  expect((await show(explicit)).issue.status).toBe("open");
});

test("a mission whose close failed is finished by the next settle, as one issue with one report", async () => {
  const a = lead(); const parent = await a.plan(["Build the upsilon widget"]);
  fault.failing = args => args[0] === "close" && args.includes(MISSION_EVIDENCE);
  await a.scout("upsilon-scout", "The layout is flat.");
  expect((await missionsOf(parent)).map((c: any) => c.status)).toEqual(["open"]);
  fault.failing = undefined;
  await a.core.session.stop(a.ctx, []);
  const missions = await missionsOf(parent);
  expect(missions.map((c: any) => c.status)).toEqual(["closed"]);
  expect((await show(qref(missions[0]))).comments).toHaveLength(1);
});

test("a mission close Kata throttles is retried by the settlement timer, with no turn end needed", async () => {
  const a = lead(); const parent = await a.plan(["Build the omega widget"]);
  fault.throttled = args => args[0] === "close" && args.includes(MISSION_EVIDENCE);
  await a.scout("omega-scout", "The layout is flat.");
  expect((await missionsOf(parent)).map((c: any) => c.status)).toEqual(["open"]);
  fault.throttled = undefined;
  // Only the drain the timer starts closes it: nothing else touches the core meanwhile.
  for (const fire of a.timers.splice(0)) fire();
  await eventually(async () => (await missionsOf(parent)).map((c: any) => c.status), ["closed"]);
});

test("sibling missions close with messages of their own, which Kata's close throttle would refuse as repeats otherwise", async () => {
  const a = lead(); const parent = await a.plan(["Build the kappa gadget"]);
  await a.scout("kappa-one", "First survey.");
  await a.scout("kappa-two", "Second survey.");
  const ids = (await missionsOf(parent)).map((c: any) => c.short_id);
  const messages = (await Promise.all(ids.map(closesOf))).flat().map(event => event.payload.message);
  expect(messages).toHaveLength(2);
  expect(new Set(messages).size).toBe(2);
});

test("a follow-up of an untracked delegate posts its new report on the mission its first run made, even one that repeats the first", async () => {
  const a = lead(); const parent = await a.plan(["Build the phi widget"]);
  await a.scout("phi-scout", "The layout is flat.");
  await a.delegates.apply(a.started("phi-scout", "List the top-level directories of the repository", { agent: "scout" }), NO_JOB);
  await a.delegates.apply({ type: "reported", id: "phi-scout", text: "The layout is flat." }, NO_JOB);
  await a.delegates.apply({ type: "exited", id: "phi-scout", outcome: "completed" }, NO_JOB);
  const missions = await missionsOf(parent);
  expect(missions.map((c: any) => c.status)).toEqual(["closed"]);
  expect((await reportsOf(qref(missions[0]))).map(c => c.body)).toEqual([
    "Report from subagent phi-scout:\n\nThe layout is flat.",
    "Report from subagent phi-scout (after a follow-up):\n\nThe layout is flat.",
  ]);
  expect(a.core.session.owes()).toBe(false);
});

test("a lead resumed before a follow-up's report reached its mission posts it from the saved record", async () => {
  const a = lead(); const parent = await a.plan(["Build the psi widget"]);
  await a.scout("psi-scout", "First pass.");
  await a.delegates.apply(a.started("psi-scout", "List the top-level directories of the repository", { agent: "scout" }), NO_JOB);
  await a.delegates.apply({ type: "reported", id: "psi-scout", text: "Second pass: two more folders." }, NO_JOB);
  fault.failing = args => args[0] === "comment";
  await a.delegates.apply({ type: "exited", id: "psi-scout", outcome: "completed" }, NO_JOB);
  fault.failing = undefined;
  const b = await resume(a);
  await b.view();
  const [mission] = await missionsOf(parent);
  expect((await reportsOf(qref(mission))).map(c => c.body)).toEqual([
    "Report from subagent psi-scout:\n\nFirst pass.",
    "Report from subagent psi-scout (after a follow-up):\n\nSecond pass: two more folders.",
  ]);
});

test("an untracked delegate whose run left no report keeps its untracked note, and a follow-up's report makes its mission", async () => {
  const a = lead(); const parent = await a.plan(["Build the chi widget"]);
  const delegate = a.delegate("chi-scout");
  await a.delegates.apply(a.started("chi-scout", "Survey the unrelated build system"), NO_JOB);
  await a.delegates.apply({ type: "exited", id: "chi-scout", outcome: "completed" }, NO_JOB);
  expect(await missionsOf(parent)).toEqual([]);
  expect(await delegate.assignment()).toContain("no Kata issue");
  expect(await delegate.unassigned()).toContain("matched no plan item or ticket");
  await a.delegates.apply(a.started("chi-scout", "Survey the unrelated build system"), NO_JOB);
  await a.delegates.apply({ type: "reported", id: "chi-scout", text: "Second pass: it is plain make." }, NO_JOB);
  await a.delegates.apply({ type: "exited", id: "chi-scout", outcome: "completed" }, NO_JOB);
  const missions = await missionsOf(parent);
  expect(missions.map((c: any) => c.status)).toEqual(["closed"]);
  expect((await reportsOf(qref(missions[0]))).map(c => c.body)).toEqual(["Report from subagent chi-scout:\n\nSecond pass: it is plain make."]);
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

test("a mission is saved with its delegate as soon as it is made, so a resumed lead still closes one whose close Kata refused", async () => {
  const a = lead(); const parent = await a.plan(["Build the xi gadget"]);
  fault.throttled = args => args[0] === "close" && args.includes(MISSION_EVIDENCE);
  await a.scout("xi-scout", "The layout is flat.");
  fault.throttled = undefined;
  const [open] = await missionsOf(parent);
  expect(open.status).toBe("open");
  expect(savedDelegates(a.entries)).toMatchObject([{ id: "xi-scout", state: "untracked", exited: "completed", mission: { ref: qref(open) } }]);
  expect(a.core.session.owes()).toBe(true);
  const b = await resume(a);
  await b.view();
  const missions = await missionsOf(parent);
  expect(missions.map((c: any) => [c.short_id, c.status])).toEqual([[open.short_id, "closed"]]);
  expect((await reportsOf(qref(open))).map(c => c.body)).toEqual(["Report from subagent xi-scout:\n\nThe layout is flat."]);
  expect(b.core.session.owes()).toBe(false);
});
