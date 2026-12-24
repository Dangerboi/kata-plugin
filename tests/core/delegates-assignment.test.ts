import { LIMITS } from "../../core/limits";
import { expect, test } from "bun:test";
import { testKataMeets } from "../support/kata-version";
import { describe } from "../../core/delegate-record";
import { TEAMMATE, teammateFor } from "../../core/delegates";
import { TODO_WORDING } from "../../core/wording";
import { HANDLE_REPLY, namesHandle, taskMarker } from "../../core/delegate-text";
import { EVIDENCE, expectRejection, holdNext, MESSAGE, MISSING_ID, OTHER_MISSING_ID, planParent } from "../support/kata-fixture";
import { delegatesFixture } from "./delegates-fixture";
import { expectRules } from "../support/rules";
import { delegateKeys, sessionParentKeys } from "../../core/model";
const DELEGATE = delegateKeys("omp"), SESSION = sessionParentKeys("omp");
const RUN_CAP = LIMITS.workflowItemsPerRun;
// Whether a delegate's exit has been settled, read the way a host moving records between threads reads it.
const settled = (a: ReturnType<typeof lead>, id: string) => describe(a.store.get(id)!).settled;

// Delegate assignment: a started delegate takes its plan task or ticket, `check` refuses and reserves, and what the lead may still start.
const { PROJECT, cwd, kata, show, issue, labels, fault, lead, LEAD, taskOf, qref, childRef, ticketRef, closeByDelegate, heldByAnotherDelegate, requestsFor, resume, closesOf, deleteIssue } = delegatesFixture();

test("a started delegate matching a plan task is assigned it: claim, teammate, delegate keys, in progress, attention ok", async () => {
  const a = lead(); const parent = await a.plan(["Build the alpha widget", "Lead keeps leading"]);
  const task = await taskOf(parent, "Build the alpha widget");
  const delegate = a.delegate("alpha");
  await a.delegates.apply(a.started("alpha", "Build the alpha widget"));
  const meta = (await show(qref(task))).issue;
  expect(meta.owner).toBe("lead-actor");
  expect(meta.metadata).toMatchObject({ teammate: "mate-alpha", [DELEGATE.subagent]: "alpha", [SESSION.session]: a.id, [DELEGATE.parentAgent]: "main", [DELEGATE.status]: "running", "todo.status": "in_progress", "work.attention": "ok" });
  const assignment = await delegate.assignment();
  expect(assignment).toContain(qref(task));
  expect(assignment).toContain("mate-alpha");
  expect(await a.delegated("Build the alpha widget")).toBe(true);
});

test("a delegate that matches nothing is untracked: holding no issue, with an explanation instead of an assignment", async () => {
  const a = lead(); const parent = await a.plan(["Build the beta widget"]);
  const before = await show(parent);
  const delegate = a.delegate("beta-scout");
  await a.delegates.apply(a.started("beta-scout", "Survey the unrelated build system"));
  expect(await delegate.assignment()).toContain("no Kata issue");
  expect(await delegate.unassigned()).toContain("no Kata issue");
  await a.delegates.apply({ type: "exited", id: "beta-scout", outcome: "completed" });
  expect((await show(parent)).children).toEqual(before.children);
});

test("a delegate whose task marks the plan parent is bound to it as read-only, and the lead is told once at the exit", async () => {
  const a = lead(); const parent = await a.plan(["Build the omega widget"]);
  const delegate = a.delegate("omega-scout");
  await a.delegates.apply(a.started("omega-scout", `task: ${parent}\nSurvey the build system`));
  const assignment = await delegate.assignment();
  expect(assignment).toContain(parent);
  expect(assignment).toContain("plan parent");
  expect(assignment).not.toContain("you have no Kata issue");
  await a.delegates.apply({ type: "exited", id: "omega-scout", outcome: "completed" });
  const told = (((await a.view()).text as string)).split("\n").filter(line => line.includes("plan parent"));
  expect(told).toHaveLength(1);
  expect(told[0]).toContain(`${parent} is this session's plan parent and can't be delegated (subagent omega-scout named it)`);
  expect((await show(parent)).issue.status).not.toBe("closed");
  expect((((await a.view()).text as string)).includes("plan parent")).toBe(false);
});

test("an automatic parent stays open while a delegate runs, and closes once it has exited", async () => {
  const a = lead(); const parent = await a.plan(["Build the nu widget"]);
  const ref = await childRef(parent, "Build the nu widget");
  await a.delegates.apply(a.started("nu", "Build the nu widget"));
  await closeByDelegate(ref, "mate-nu");
  await a.view();
  expect((await show(parent)).issue.status).toBe("open");
  await a.delegates.apply({ type: "exited", id: "nu", outcome: "completed" });
  await a.view();
  expect((await show(parent)).issue.status).toBe("closed");
});

test("check refuses a ticket outside the plan that another agent of the same run holds, with advice; an item of the plan is shared", async () => {
  const a = lead(); await a.plan(["Build the lambda widget"]);
  const ticket = `${PROJECT}#${await issue("Held ticket")}`;
  const [first] = await a.delegates.check([`Work ${ticket}`], "lambda-1", { run: "r1" });
  expect(first.run).toBe("r1");
  await a.delegates.apply(a.started("lam1", `Work ${ticket}`, { call: "lambda-1", run: "r1" }));
  await expectRejection(a.delegates.check([`Work ${ticket}`], "lambda-2", { run: "r1" }), /already delegated\. Wait for the agent that holds it/);
  const [item] = await a.delegates.check(['Complete "Build the lambda widget"'], "lambda-3", { run: "r1" });
  await a.delegates.apply(a.started("lam3", 'Complete "Build the lambda widget"', { call: "lambda-3", run: "r1" }));
  const [shared] = await a.delegates.check(['Complete "Build the lambda widget"'], "lambda-4", { run: "r1" });
  expect(shared).toMatchObject({ shares: item.ref });
  expect(shared.ref).toBeUndefined();
  await expectRejection(a.delegates.check(['Complete "Build the lambda widget"'], "lambda-5", { run: "r2" }), /already delegated/);
});

test("check refuses a task naming two plan items, an already delegated task, and an unclaimable ticket", async () => {
  const a = lead(); await a.plan(["Build the iota widget", "Build the kappa widget"]);
  await expectRejection(a.delegates.check(['Do "Build the iota widget" and "Build the kappa widget"'], undefined, undefined), /names more than one/);
  const [first] = await a.delegates.check(['Complete "Build the iota widget"'], "iota-call", undefined);
  expect(first.ref).toMatch(new RegExp(`^${PROJECT}#`));
  await a.delegates.apply(a.started("iota", 'Complete "Build the iota widget"', { call: "iota-call" }));
  await expectRejection(a.delegates.check(['Complete "Build the iota widget"'], undefined, undefined), /already delegated/);
  const foreign = await issue("Someone else's ticket");
  await kata(["claim", foreign, "--as", "someone-else", "--json"]);
  await expectRejection(a.delegates.check([`Work ${PROJECT}#${foreign}`], undefined, undefined), /cannot be delegated/);
});

test("check's refusal of a ticket another name owns says how to claim it; a closed ticket and another teammate's do not", async () => {
  const a = lead(); await a.plan(["Build the chi widget"]);
  const foreign = `${PROJECT}#${await issue("Assigned on its page")}`;
  await kata(["claim", foreign, "--as", "someone-else", "--json"]);
  if (testKataMeets("0.27.0")) await expectRejection(a.delegates.check([`Work ${foreign}`], undefined, undefined), /cannot be delegated.*kata claim [^\n]*first\. If /s);
  await expectRejection(a.delegates.check([`Work ${foreign}`], undefined, undefined), /^(?!.*\.\.)/s);
  const mate = `${PROJECT}#${await issue("Another teammate's")}`;
  await kata(["claim", mate, "--as", "someone-else", "--json"]);
  await kata(["meta", "set", mate, "teammate", "other-mate", "--json"]);
  await expectRejection(a.delegates.check([`Work ${mate}`], undefined, undefined), /cannot be delegated(?!.*kata claim)/s);
  const closed = `${PROJECT}#${await issue("Closed ticket")}`;
  await kata(["close", closed, "--wontfix", "--message", MESSAGE, "--json"]);
  await expectRejection(a.delegates.check([`Work ${closed}`], undefined, undefined), /cannot be delegated(?!.*kata claim)/s);
});

test("a delegate's todo refusal of a ticket another name owns carries no claim hint", async () => {
  const a = lead(); await a.plan(["Build the sigma widget"]);
  await a.delegates.apply(a.started("sigma", "Build the sigma widget"));
  const foreign = `${PROJECT}#${await issue("Owned by someone else")}`;
  await kata(["claim", foreign, "--as", "someone-else", "--json"]);
  const result = await a.delegate("sigma").todo("append", { items: [`${foreign}: sigma step`] });
  const text = JSON.stringify(result);
  expect(text).toContain(foreign);
  expect(text).toContain("belongs to teammate (none), not mate-sigma");
  expect(text).not.toContain("kata claim");
});

test("check refuses to delegate a ticket that other open plan items name, and allows it once it is the last one", async () => {
  const a = lead();
  const ref = await ticketRef("Shared ticket");
  // A plan whose items all name tickets has no parent, so `plan()` does not apply.
  const init = await a.core.todo.apply(a.ctx, "init", { items: [`${ref}: write the omicron parser`, `${ref}: test the omicron parser`] });
  expect(init.failed).toBeUndefined();
  // The delegate would close the ticket and strand the lead's other item on it.
  await expectRejection(a.delegates.check([`Do "${ref}: test the omicron parser"`], undefined, undefined), /other open plan items name it/);
  await expectRejection(a.delegates.check([`Work ${ref}`], undefined, undefined), /other open plan items name it/);
  const done = await a.core.todo.apply(a.ctx, "done", { task: `${ref}: write the omicron parser`, message: "Wrote the omicron parser and verified it against the fixture.", evidence: ["test:delegates fixture"] });
  expect(done.failed).toBeUndefined();
  expect(await a.delegates.check([`Do "${ref}: test the omicron parser"`], undefined, undefined)).toEqual([{ ref, ticket: true, title: "test the omicron parser" }]);
  expect(await a.delegates.check([`Work ${ref}`], undefined, undefined)).toEqual([{ ref, ticket: true, title: "test the omicron parser" }]);
});

test("a ticket item's quoted visible title or a backticked task: mark works it and leaves a cited ticket as context", async () => {
  const a = lead();
  const [ref, other] = [await ticketRef("Parser ticket"), await ticketRef("Prior audit ticket")];
  const init = await a.core.todo.apply(a.ctx, "init", { items: [`${ref}: write the pi parser`] });
  expect(init.failed).toBeUndefined();
  const expected = [{ ref, ticket: true, title: "write the pi parser", context: [other] }];
  expect(await a.delegates.check([`${ref}: do "write the pi parser" (ref: ${other})`], undefined, undefined)).toEqual(expected);
  expect(await a.delegates.check([`**Task:** \`${ref}\`. Background: ${other}`], undefined, undefined)).toEqual(expected);
});

test("parallel spawns naming nothing are not refused next to open ticket items, and bind none of them", async () => {
  const a = lead();
  const epic = await ticketRef("Suite epic");
  const ship = await ticketRef("Ship it");
  const init = await a.core.todo.apply(a.ctx, "init", { ref: epic, items: [`${ship}: package, docs and changelog`, `${epic}: full suite, deep-review rounds until clean`] });
  expect(init.failed).toBeUndefined();
  expect((await a.core.todo.apply(a.ctx, "start", { task: `${ship}: package, docs and changelog` })).failed).toBeUndefined();
  const spawns = ["standards", "spec", "correctness"].map(axis => `${axis} axis. Review the diff against the deep-review rounds so far and report findings.\nReview${axis}`);
  expect((await a.delegates.check(spawns, undefined, undefined)).map(r => r.ref)).toEqual([undefined, undefined, undefined]);
});

test("a spawn naming a ticket outside the plan is reserved as that ticket and assigned it", async () => {
  const a = lead(); await a.plan(["Build the lambda widget"]);
  const ref = await ticketRef("Outside ticket");
  const [reserved] = await a.delegates.check([`Work ${ref}: write the thing`], "lambda-call", undefined);
  expect(reserved).toEqual({ ref, ticket: true, title: "Outside ticket" });
  await a.delegates.apply(a.started("lambda", `Work ${ref}`, { call: "lambda-call" }));
  expect((await show(ref)).issue.metadata[DELEGATE.subagent]).toBe("lambda");
  expect(await a.delegate("lambda").assignment()).toContain(ref);
});

test("a delegate naming a ticket outside the plan keeps it when Kata is unreachable for that one read, and is assigned it on its next use", async () => {
  const a = lead(); await a.plan(["Build the xi widget"]);
  const ticket = (await kata(["create", "Outage ticket", "--force-new", "--json"])).issue.short_id, ref = `${PROJECT}#${ticket}`;
  const delegate = a.delegate("xi");
  fault.unreachable = args => args[0] === "show" && args.includes(ref);
  await a.delegates.apply(a.started("xi", `Work ${ref}`));
  expect(await delegate.assignment()).toBeUndefined();
  fault.unreachable = undefined;
  await a.delegates.retryAssignment("xi", { wake: false });
  expect(await delegate.assignment()).toContain(ref);
  expect((await show(ref)).issue.metadata[DELEGATE.subagent]).toBe("xi");
});

for (const closed of [false, true]) test(`a delegate refused an issue another delegate holds leaves it with its holder when it exits, the holder's issue ${closed ? "closed" : "open"}`, async () => {
  const a = lead(); const parent = await a.plan(["Build the mu widget", "Lead step"]);
  const ref = await childRef(parent, "Build the mu widget");
  await a.delegates.check(["Build the mu widget"], "late-call", undefined);
  await heldByAnotherDelegate(ref, "mu-holder");
  await a.delegates.apply(a.started("mu-late", "Build the mu widget", { call: "late-call" }));
  expect(await a.delegate("mu-late").assignment()).toBeUndefined();
  expect(await a.delegate("mu-late").unassigned()).toContain("belongs to a delegate");
  if (closed) await closeByDelegate(ref, "mate-mu-holder");
  await a.delegates.apply({ type: "exited", id: "mu-late", outcome: "failed" });
  const view = await show(ref);
  expect(labels(view)).not.toContain("needs-review");
  expect(view.issue.metadata).toMatchObject({ teammate: "mate-mu-holder", [DELEGATE.subagent]: "mu-holder", [DELEGATE.status]: "running" });
  expect(JSON.stringify(view)).not.toContain("mu-late");
});

test("a delegate whose assignment failed on an issue another teammate owns leaves only its report on it when it exits", async () => {
  const a = lead(); const parent = await a.plan(["Build the nu gadget", "Lead step"]);
  const ref = await childRef(parent, "Build the nu gadget");
  // Another teammate of the lead's actor took the task. No delegate marker says so, so the spawn is not refused up front.
  await kata(["meta", "set", ref, "teammate", "other-mate", "--json"]);
  await a.delegates.apply(a.started("nu-gadget", "Build the nu gadget"));
  expect(await a.delegate("nu-gadget").unassigned()).toContain("belongs to teammate other-mate");
  await a.delegates.apply({ type: "ranTool", id: "nu-gadget" });
  await a.delegates.apply({ type: "reported", id: "nu-gadget", text: "I could not take the task." });
  const before = await show(ref), notified = await requestsFor(ref);
  await a.delegates.apply({ type: "exited", id: "nu-gadget", outcome: "completed" });
  const view = await show(ref);
  expect(view.issue.metadata).toEqual(before.issue.metadata);
  expect(labels(view)).toEqual(labels(before));
  expect((view.comments ?? []).map((comment: any) => comment.body)).toEqual([expect.stringContaining("I could not take the task.")]);
  expect(await requestsFor(ref)).toBe(notified);
  expect(a.core.session.owes()).toBe(false);
});

test("check binds nothing for a spawn naming a blocked item, a plan task or a ticket item, and says where its report goes", async () => {
  const a = lead();
  const ref = await ticketRef("Blocked ticket");
  await a.plan(["Build the rho gizmo", `${ref}: wire the rho gizmo`]);
  for (const task of ["Build the rho gizmo", `${ref}: wire the rho gizmo`]) {
    expect((await a.core.todo.apply(a.ctx, "block", { task, reason: "Waiting on the vendor's reply about the rho gizmo." })).failed).toBeUndefined();
  }
  const [plain, ticket] = await a.delegates.check(['Do "Build the rho gizmo"', `Work ${ref}`], undefined, undefined);
  expect([plain.ref, plain.ticket, ticket.ref, ticket.ticket]).toEqual([undefined, undefined, undefined, undefined]);
  expect(ticket.blocked?.ref).toBe(ref);
});

test("a delegate that starts unchecked on a ticket other open items name is untracked, as check refuses it", async () => {
  const a = lead();
  const epic = await ticketRef("Sigma epic");
  expect((await a.core.todo.apply(a.ctx, "init", { ref: epic, items: [`${epic}: write the sigma parser`, `${epic}: test the sigma parser`] })).failed).toBeUndefined();
  const text = `Do "${epic}: test the sigma parser"`;
  // No check saw this spawn (todo init and the task call shared a batch): the delegate would close the epic and strand the other item.
  await a.delegates.apply(a.started("sigma-test", text));
  expect(await a.delegate("sigma-test").assignment()).toContain("no Kata issue");
  expect((await show(epic)).issue.metadata[DELEGATE.subagent]).toBeUndefined();
});

test("a delegate that starts unchecked on a ticket another teammate owns is untracked, as check refuses it", async () => {
  const a = lead(); await a.plan(["Build the tau widget"]);
  const foreign = await issue("Tau's ticket");
  await kata(["claim", foreign, "--as", "someone-else", "--json"]);
  await a.delegates.apply(a.started("tau", `Work ${PROJECT}#${foreign}`));
  expect(await a.delegate("tau").assignment()).toContain("no Kata issue");
  // A delegate never claims tickets or sets its own teammate.
  expect(await a.delegate("tau").assignment()).not.toContain("kata claim");
});

test("start fills the lead's teammate and the delegate's own, salted by the lead's session", async () => {
  const a = lead(); const parent = await a.plan(["Build the upsilon widget"]);
  await a.delegates.start({ id: "upsilon", sessionId: "upsilon", leadSessionId: a.id, text: "Build the upsilon widget" });
  const ref = await childRef(parent, "Build the upsilon widget");
  expect((await show(ref)).issue.metadata).toMatchObject({ teammate: teammateFor("upsilon", a.id), [DELEGATE.subagent]: "upsilon" });
  await a.delegates.apply({ type: "ranTool", id: "upsilon" });
  await a.delegates.apply({ type: "exited", id: "upsilon", outcome: "completed" });
  expect((await show(ref)).issue.metadata.teammate).toBe(LEAD);
});

test("a refusal for a delegated task gives the host's refresh words", async () => {
  const a = lead(undefined, { ...TODO_WORDING, refresh: "Send the list again to refresh." }); await a.plan(["Build the chi widget", "Lead step"]);
  await a.delegates.apply(a.started("chi", "Build the chi widget"));
  const result = await a.core.todo.apply(a.ctx, "done", { task: "Build the chi widget", message: "Finished the chi widget and checked it with the fixture.", evidence: ["test:delegates fixture"] });
  expect(result.failed).toBeDefined();
  expect(result.text).toContain("is delegated");
  expect(result.text).toContain("Send the list again to refresh.");
});

test("a long init message titles the automatic parent cut to 120 characters", async () => {
  const a = lead();
  const result = await a.core.todo.apply(a.ctx, "init", { items: ["Build the omega widget"], message: `Omega plan ${"x".repeat(200)}` });
  expect(result.failed).toBeUndefined();
  expect((await show(planParent(result))).issue.title).toHaveLength(120);
});

test("session end can be called detached from the session object, as a host may", async () => {
  const a = lead(); await a.plan(["Build the psi widget"]);
  fault.throttled = args => args[0] === "close";
  await a.core.todo.apply(a.ctx, "done", { task: "Build the psi widget", message: MESSAGE, evidence: EVIDENCE });
  fault.throttled = undefined;
  const { end } = a.core.session;
  expect(await end(a.ctx)).toBe(true);
});

test("a check that finishes after its spawn's delegate started still gives the delegate its plan item", async () => {
  const a = lead(); const parent = await a.plan(["Build the sigma widget", "Lead step"]);
  const ref = await childRef(parent, "Build the sigma widget");
  const held = holdNext();
  fault.holding = held.before;
  held.arm();
  const checking = a.delegates.check(["Build the sigma widget"], "sigma-call", undefined);
  await held.entered;
  // The spawn went on without waiting for its check: the delegate starts, and the check lands its reservation afterwards.
  const starting = a.delegates.apply(a.started("sigma", "Build the sigma widget", { call: "sigma-call" }));
  held.release();
  await Promise.all([checking, starting]);
  expect(await a.delegate("sigma").assignment()).toContain(ref);
  expect((await show(ref)).issue.metadata[DELEGATE.subagent]).toBe("sigma");
});

test("a call released while its check is still running leaves no reservation once the check finishes", async () => {
  const a = lead(); const parent = await a.plan(["Build the upsilon widget", "Lead step"]);
  const ref = await childRef(parent, "Build the upsilon widget");
  const held = holdNext();
  fault.holding = held.before;
  held.arm();
  const checking = a.delegates.check(["Build the upsilon widget"], "upsilon-call", undefined);
  await held.entered;
  a.delegates.release("upsilon-call");
  held.release();
  await checking;
  const [again] = await a.delegates.check(["Build the upsilon widget"], "upsilon-next", undefined);
  expect(again).toMatchObject({ ref });
});

test("a delegate's core restores nothing from the saved entries of the session it shares with its lead", async () => {
  const a = lead(); await a.plan(["Build the tau widget", "Lead step"]);
  fault.throttled = args => args[0] === "close";
  await a.core.todo.apply(a.ctx, "done", { task: "Lead step", message: MESSAGE, evidence: EVIDENCE });
  fault.throttled = undefined;
  expect(a.core.session.owes()).toBe(true);
  await a.delegates.apply(a.started("tau", "Build the tau widget"));
  // A host without a session of its own for the delegate (Claude Code) gives its context the lead's id and entries.
  const own = a.core.delegate("tau");
  await own.todo.apply({ cwd, agent: { kind: "sub", id: "tau" }, sessionManager: { getSessionId: () => a.id, getBranch: () => a.entries, getHeader: () => ({}) } }, "view", {});
  expect(own.session.owes()).toBe(false);
  expect(a.core.session.owes()).toBe(true);
});

test("a delegate's done on an item of its own plan writes the item's final status", async () => {
  const a = lead(); const parent = await a.plan(["Build the zeta widget", "Lead step"]);
  const ref = await childRef(parent, "Build the zeta widget");
  await a.delegates.apply(a.started("zeta", "Build the zeta widget"));
  const own = a.delegate("zeta");
  expect((await own.todo("init", { items: ["Zeta sub step"] })).failed).toBeUndefined();
  const done = await own.todo("done", { task: "Zeta sub step", message: "Wrote the zeta sub step and verified it against the fixture.", evidence: ["test:delegates fixture"] });
  expect(done.failed, done.text).toBeUndefined();
  const child = (await show(ref)).children.find((c: any) => c.title === "Zeta sub step");
  expect(child.status).toBe("closed");
  expect(child.metadata["todo.status"]).toBe("completed");
});

test("a delegate's ticket item that names a sibling another live delegate holds does not tidy it when it closes", async () => {
  const a = lead(); await a.plan(["Build the eta2 widget", "Lead step"]);
  const sibling = await ticketRef("Sibling ticket");
  await a.delegates.apply(a.started("eta2", "Build the eta2 widget"));
  const own = a.delegate("eta2");
  expect((await own.todo("init", { items: [`${sibling}: read the sibling`] })).failed).toBeUndefined();
  await heldByAnotherDelegate(sibling, "other");
  await closeByDelegate(sibling, "mate-other");
  expect((await own.todo("view", {})).failed).toBeUndefined();
  const metadata = (await show(sibling)).issue.metadata;
  expect(metadata[DELEGATE.status]).toBe("running");
  expect(metadata[DELEGATE.subagent]).toBe("other");
});

test("a delegate's ticket item whose ticket still carries another delegate's keys is not tidied, whatever its owner and teammate (it has neither)", async () => {
  const a = lead(); await a.plan(["Build the eta3 widget", "Lead step"]);
  const sibling = await ticketRef("Sibling ticket");
  await a.delegates.apply(a.started("eta3", "Build the eta3 widget"));
  const own = a.delegate("eta3");
  expect((await own.todo("init", { items: [`${sibling}: read the sibling`] })).failed).toBeUndefined();
  await kata(["meta", "set", sibling, DELEGATE.subagent, "other", "--json"]);
  await kata(["meta", "set", sibling, DELEGATE.status, "running", "--json"]);
  await kata(["close", sibling, "--done", "--message", MESSAGE, "--evidence", EVIDENCE[0], "--json"]);
  expect((await own.todo("view", {})).failed).toBeUndefined();
  const metadata = (await show(sibling)).issue.metadata;
  expect(metadata[DELEGATE.status]).toBe("running");
  expect(metadata[DELEGATE.subagent]).toBe("other");
});

test("each delegate's own archive id lands on its own issue, beside the lead's session id", async () => {
  const a = lead(); const parent = await a.plan(["Build the sigma widget", "Build the tau widget"]);
  const sigma = await childRef(parent, "Build the sigma widget"), tau = await childRef(parent, "Build the tau widget");
  await a.delegates.apply(a.started("sigma", "Build the sigma widget", { archiveId: "omp:sigma-header" }));
  await a.delegates.apply(a.started("tau", "Build the tau widget", { archiveId: "omp:tau-header" }));
  expect((await show(sigma)).issue.metadata).toMatchObject({ [DELEGATE.archive]: "omp:sigma-header", [SESSION.session]: a.id });
  expect((await show(tau)).issue.metadata).toMatchObject({ [DELEGATE.archive]: "omp:tau-header", [SESSION.session]: a.id });
});

test("a delegate that starts without an archive id leaves the key off until an archived event brings it, and the same id again writes nothing", async () => {
  const a = lead(); const parent = await a.plan(["Build the upsilon widget", "Lead step"]);
  const ref = await childRef(parent, "Build the upsilon widget");
  await a.delegates.apply(a.started("upsilon", "Build the upsilon widget"));
  expect((await show(ref)).issue.metadata[DELEGATE.archive]).toBeUndefined();
  let writes = 0;
  fault.failing = args => { if (args[0] === "meta" && args[1] === "set" && args[3] === DELEGATE.archive) writes++; return false; };
  await a.delegates.apply({ type: "archived", id: "upsilon", archiveId: "omp:upsilon-header" });
  await a.delegates.apply({ type: "archived", id: "upsilon", archiveId: "omp:upsilon-header" });
  expect(writes).toBe(1);
  expect((await show(ref)).issue.metadata[DELEGATE.archive]).toBe("omp:upsilon-header");
  await a.delegates.apply({ type: "archived", id: "upsilon", archiveId: "omp:upsilon-second" });
  expect(writes).toBe(2);
  expect((await show(ref)).issue.metadata[DELEGATE.archive]).toBe("omp:upsilon-second");
});

test("a delegate with no issue gets no archive key anywhere", async () => {
  const a = lead(); const parent = await a.plan(["Build the phi widget"]);
  const before = await show(parent);
  await a.delegates.apply(a.started("phi-scout", "Survey the unrelated build system", { archiveId: "omp:phi-header" }));
  await a.delegates.apply({ type: "archived", id: "phi-scout", archiveId: "omp:phi-second" });
  expect((await show(parent)).children).toEqual(before.children);
  expect((await show(parent)).issue.metadata[DELEGATE.archive]).toBeUndefined();
});

for (const [text, names] of [
  ["Check comment c:52q392 and report", true], ["check xvfk:52q392", true], ["check kata-plugin#xvfk:52q392.", true], ["(xvfk:52q392)", true],
  ["Verify c:52q392 and xvfk:0abc123", true],
  ["Open C:\\Users\\x and c:/tmp/a", false], ["c:12345 and abcd:xyz", false], ["see https://h/a:52q392ab", false],
  ["see https://h/path/xvfk:52q392", false], ["xvfk:52q392ABC", false], ["", false],
  // Evidence forms and status words are not handles: their parts fall outside Kata's id alphabet (no i, l, o or u), or the form is the evidence's own.
  ["--evidence commit:abc1234", false], ["--evidence test:vitest", false], ["test:123456 passed", false], ["docbank:123456", false], ["status:blocked", false], ["mode:release", false], ["pr:1234567", false],
  ["no-change-audit:nothingchanged", false], ["reviewed-paths:srcmodels", false],
  // Evidence forms spelled in the alphabet whose value is not six characters, and a suffix shorter than six.
  ["--evidence sha256:e3b0c44298fc1c", false], ["head:a1b2c3d", false], ["attachment:01hx7k9m2q", false], ["attachment:01hx7k", false], ["sha256:e3b0c4", false],
  ["xvfk:52q39", false],
  // Kata lengthens a handle until it is unique in the project: a suffix of 6 or more characters is one.
  ["xvfk:52q3929", true], ["c:52q3929", true], ["kata-plugin#xvfk:52q3929", true],
] as const) test(`namesHandle(${JSON.stringify(text)}) is ${names}`, () => expect(namesHandle(text)).toBe(names));

const briefOf = async (a: ReturnType<typeof lead>, name: string, text: string, extra = {}) => {
  await a.delegates.apply(a.started(name, text, extra));
  return (await a.delegate(name).assignment()) as string;
};

test("a delegate whose task names a comment handle is told the typed reply once; one that names none gets the same brief as before", async () => {
  const a = lead(); await a.plan(["Check the yp widget", "Check the yq widget", "Lead step"]);
  const plain = await briefOf(a, "yp", 'Complete "Check the yp widget"');
  const named = await briefOf(a, "yq", 'Complete "Check the yq widget": confirm xvfk:52q392 or c:aaaaaa');
  expect(plain).not.toContain("--confirm");
  expect(named.split(HANDLE_REPLY).length).toBe(2);
  expect(named).toContain("--confirm|--refute <handle> --body-stdin");
  expect(named).toContain("--supersede");
  expect(named).toContain("<issue>:<suffix>");
});

test("a batch context that names a handle counts as the task text", async () => {
  const a = lead(); await a.plan(["Check the yr widget", "Lead step"]);
  expect(await briefOf(a, "yr", 'Complete "Check the yr widget"', { context: "Findings live in kata-plugin#xvfk:52q392" })).toContain(HANDLE_REPLY);
});

test("the sentence names the CLI form and stacks with the leave-open phrase", async () => {
  const a = lead(); await a.plan(["Check the yt widget", "Lead step"]);
  const brief = await briefOf(a, "yt", 'Complete "Check the yt widget": refute xvfk:52q392. Leave the Kata issue open.');
  expect(brief).toContain(HANDLE_REPLY);
  expectRules(brief, "leave-open-phrase");
});

test("the flag survives a resumed lead, a follow-up naming no handle and a wake with empty text; a later handle sets it", async () => {
  const a = lead(); await a.plan(["Check the yu widget", "Lead step"]);
  await briefOf(a, "yu", 'Complete "Check the yu widget": confirm xvfk:52q392');
  await a.delegates.apply({ type: "ranTool", id: "yu" });
  await a.delegates.apply({ type: "exited", id: "yu", outcome: "completed" });
  const b = await resume(a);
  await b.delegates.apply(b.started("yu", "One more pass, please."));
  expect(await b.delegate("yu").assignment()).toContain(HANDLE_REPLY);
  await b.delegates.apply(b.started("yu", ""));
  expect(await b.delegate("yu").assignment()).toContain(HANDLE_REPLY);
  const c = lead(); await c.plan(["Check the yv widget", "Lead step"]);
  await briefOf(c, "yv", 'Complete "Check the yv widget"');
  await c.delegates.apply({ type: "ranTool", id: "yv" });
  await c.delegates.apply({ type: "exited", id: "yv", outcome: "completed" });
  await c.delegates.apply(c.started("yv", "Now check xvfk:52q392"));
  expect(await c.delegate("yv").assignment()).toContain(HANDLE_REPLY);
});

test("an untracked delegate whose task names a handle keeps its untracked brief", async () => {
  const a = lead(); await a.plan(["Check the yw widget", "Lead step"]);
  const brief = await briefOf(a, "yw", "Survey the unrelated build system for xvfk:52q392");
  expect(brief).toContain("no Kata issue");
  expect(brief).not.toContain("--confirm");
});

test("start of a second item names the item it sent back to pending; delegated items stay in progress through a start", async () => {
  const a = lead(); const parent = await a.plan(["Build the rho widget", "Build the sigma widget", "Build the tau widget"]);
  const [rho, sigma, tau] = await Promise.all(["rho", "sigma", "tau"].map(n => childRef(parent, `Build the ${n} widget`)));
  const status = async (ref: string) => (await show(ref)).issue.metadata["todo.status"];
  const second = await a.core.todo.apply(a.ctx, "start", { task: "Build the sigma widget" });
  const text = second.text as string;
  expect(text).toContain('"Build the rho widget" went back');
  expect(text).toContain("back to pending");
  expect(text).toContain("need no start");
  expect(await status(rho)).toBe("pending");
  await a.delegates.apply(a.started("rho", 'Complete "Build the rho widget"'));
  await a.delegates.apply(a.started("sigma", 'Complete "Build the sigma widget"'));
  expect(await status(rho)).toBe("in_progress");
  expect(await status(sigma)).toBe("in_progress");
  const third = await a.core.todo.apply(a.ctx, "start", { task: "Build the tau widget" });
  expect(third.text).not.toContain("back to pending");
  expect(await status(rho)).toBe("in_progress");
  expect(await status(sigma)).toBe("in_progress");
  expect(await status(tau)).toBe("in_progress");
});

test("a spawn working one plan item and citing an outside ticket works the item, tells its delegate to only read the ticket, and leaves the ticket alone", async () => {
  const a = lead(); const parent = await a.plan(["Build the sigma widget", "Lead step"]);
  const item = await childRef(parent, "Build the sigma widget");
  const outside = await ticketRef("Background ticket");
  const text = `Work "Build the sigma widget". Background: see ${outside} for the history.`;
  const [reserved] = await a.delegates.check([text], "sigma-call", undefined);
  expect(reserved).toMatchObject({ ref: item, context: [outside] });
  await a.delegates.apply(a.started("sigma", text, { call: "sigma-call" }));
  expect(await a.delegate("sigma").assignment()).toContain(`Context only: ${outside}`);
  expect((await show(item)).issue.metadata[DELEGATE.subagent]).toBe("sigma");
  const background = (await show(outside)).issue;
  expect(background.metadata[DELEGATE.subagent]).toBeUndefined();
  expect(background.owner ?? "").not.toBe(LEAD);
});

test("a follow-up run of a delegate that cited a ticket is told again to only read it, whatever its new text says", async () => {
  const a = lead(); const parent = await a.plan(["Build the chi widget", "Lead step"]);
  const item = await childRef(parent, "Build the chi widget");
  const outside = await ticketRef("Chi background");
  await a.delegates.apply(a.started("chi", `task: ${item}. Background: ${outside}`));
  await a.delegates.apply({ type: "ranTool", id: "chi" });
  await a.delegates.apply({ type: "exited", id: "chi", outcome: "completed" });
  await a.delegates.apply(a.started("chi", "Now finish the rest."));
  const assignment = await a.delegate("chi").assignment();
  expect(assignment).toContain(item);
  expect(assignment).toContain(`Context only: ${outside}`);
  expect((await show(outside)).issue.metadata[DELEGATE.subagent]).toBeUndefined();
});

test("two spawns of one batch citing the same ticket as context are both reserved, each told to only read it", async () => {
  const a = lead(); const parent = await a.plan(["Build the psi widget", "Build the omega widget"]);
  const [psi, omega] = await Promise.all(["psi", "omega"].map(n => childRef(parent, `Build the ${n} widget`)));
  const shared = await ticketRef("Shared background");
  const reserved = await a.delegates.check([`task: ${psi}. Background: ${shared}`, `plan item: ${omega}. Background: ${shared}`], "batch-call", undefined);
  expect(reserved).toMatchObject([{ ref: psi, context: [shared] }, { ref: omega, context: [shared] }]);
  await a.delegates.apply(a.started("psi", `task: ${psi}. Background: ${shared}`, { call: "batch-call", index: 0 }));
  await a.delegates.apply(a.started("omega", `plan item: ${omega}. Background: ${shared}`, { call: "batch-call", index: 1 }));
  for (const name of ["psi", "omega"]) expect(await a.delegate(name).assignment()).toContain(`Context only: ${shared}.`);
  expect((await show(shared)).issue.metadata[DELEGATE.subagent]).toBeUndefined();
});

test("a spawn citing two outside tickets with none marked is still refused, and marking one works it", async () => {
  const a = lead(); await a.plan(["Build the tau widget"]);
  const [x, y] = [await ticketRef("Ticket X"), await ticketRef("Ticket Y")];
  await expectRejection(a.delegates.check([`Look at ${x} and ${y}`], undefined, undefined), /one ticket per task[\s\S]*"task: <ref>"/);
  expect(await a.delegates.check([`task: ${x}; ${y} is background`], undefined, undefined)).toEqual([{ ref: x, ticket: true, title: "Ticket X", context: [y] }]);
});

test("a deferred last-task close that lands in a later op's sweep closes the automatic parent in that op", async () => {
  const a = lead(); const parent = await a.plan(["Only task"]);
  fault.throttled = args => args[0] === "close" && args[1] !== parent;
  const refused = await a.core.todo.apply(a.ctx, "done", { task: "Only task", message: MESSAGE, evidence: EVIDENCE });
  fault.throttled = undefined;
  expect(refused.failed).toBeUndefined();
  expect((await show(parent)).children[0].status).toBe("open");
  fault.skew = 120_000;
  // The op itself closes nothing: the close deferred above lands in its sweep, and the parent is audited after it.
  await a.core.todo.apply(a.ctx, "append", { items: ["Only task"] });
  expect((await show(parent)).issue).toMatchObject({ status: "closed", closed_reason: "done" });
});

test("a spawn quoting a task of a session-local plan beside an outside ticket does not reserve the ticket", async () => {
  const outside = await ticketRef("Outside reading ticket");
  const a = lead();
  // Kata is down when the plan starts, so the plan is local.
  fault.unreachable = () => true;
  expect(JSON.stringify(await a.core.todo.apply(a.ctx, "init", { items: ["Build the sigma widget"] }))).toContain("Session-local plan");
  fault.unreachable = undefined;
  const [reserved] = await a.delegates.check([`Work "Build the sigma widget"; see ${outside}`], "sigma-call", undefined);
  expect(reserved.ref).toBeUndefined();
  expect(reserved.ticket).toBeUndefined();
});

test("check reads a missing cited ref as text, but refuses a missing ref marked as the task and still reserves a real ticket", async () => {
  const a = lead(); await a.plan(["Build the sigma widget"]);
  const gone = `${PROJECT}#${MISSING_ID}`, gone2 = `${PROJECT}#${OTHER_MISSING_ID}`;
  expect(await a.delegates.check([`Summarise {"pr":"${gone}"}`], undefined, undefined)).toEqual([{}]);
  expect(await a.delegates.check([`Compare ${gone} with ${gone2}`], undefined, undefined)).toEqual([{}]);
  await expectRejection(a.delegates.check([`task: ${gone}`], undefined, undefined), /no such issue/);
  const real = await issue("A real ticket");
  const [reserved] = await a.delegates.check([`Work ${PROJECT}#${real}`], undefined, undefined);
  expect(reserved).toMatchObject({ ref: `${PROJECT}#${real}`, ticket: true });
});

test("a readable name leads the teammate, a salt and the id keep one label apart, and a long name still fits", () => {
  expect(teammateFor("id-1", "lead", "Parser Scan")).toMatch(/^parser-scan-[0-9a-f]{6}$/);
  expect(teammateFor("id-1", "lead", "Parser Scan")).not.toBe(teammateFor("id-2", "lead", "Parser Scan"));
  expect(teammateFor("id-1", "lead", "Parser Scan " + "x".repeat(80))).toMatch(TEAMMATE);
  expect(teammateFor("id-1", "lead")).toBe(teammateFor("id-1", "lead", undefined));
  expect(teammateFor("id-1", "lead", "")).toBe(teammateFor("id-1", "lead"));
});

test("a delegate's name and Workflow place go on its issue, and a rollback puts the keys back", async () => {
  const a = lead(); const parent = await a.plan(["Build the xi widget"]);
  const ref = qref(await taskOf(parent, "Build the xi widget"));
  await a.delegates.apply(a.started("xi", "Build the xi widget", { name: "Xi scan", run: "wf_x", runAgent: 3 }));
  expect((await show(ref)).issue.metadata).toMatchObject({ [DELEGATE.name]: "Xi scan", [DELEGATE.run]: "wf_x", [DELEGATE.runAgent]: "3" });
  await a.delegates.apply({ type: "exited", id: "xi", outcome: "completed" });
  const metadata = (await show(ref)).issue.metadata;
  expect(metadata[DELEGATE.name]).toBeUndefined();
  expect(metadata[DELEGATE.run]).toBeUndefined();
});

test("a second delegate on an item takes over the open sub-items the first one made, and its rollback gives them back", async () => {
  const a = lead(); const parent = await a.plan(["Build the tau widget", "Lead step"]);
  const ref = await childRef(parent, "Build the tau widget");
  const first = a.delegate("tau-one");
  await a.delegates.apply(a.started("tau-one", "Build the tau widget"));
  await first.assignment();
  expect((await first.todo("init", { items: ["Tau a", "Tau b", "Tau c", "Tau d"] })).failed).toBeUndefined();
  await a.delegates.apply({ type: "ranTool", id: "tau-one" });
  await a.delegates.apply({ type: "exited", id: "tau-one", outcome: "completed" });
  const teammates = async () => Object.fromEntries((await show(ref)).children.map((c: any) => [c.title, c.metadata?.teammate]));
  const made = await teammates();
  expect(made["Tau a"]).toBe("mate-tau-one");
  const moved = Object.fromEntries(Object.entries(made).map(([title, mate]) => [title, mate === "mate-tau-one" ? "mate-tau-two" : mate]));
  // A pi child is a process of its own: it holds no record of the first one.
  a.store.drop("tau-one");
  await a.delegates.apply(a.started("tau-two", "Build the tau widget"));
  expect(await teammates()).toEqual(moved);
  await a.delegates.apply({ type: "exited", id: "tau-two", outcome: "completed" });
  expect(await teammates()).toEqual(made);
});

test("a rollback releases the item though a sub-item it took over was deleted meanwhile", async () => {
  const a = lead(); const parent = await a.plan(["Build the rho widget", "Lead step"]);
  const ref = await childRef(parent, "Build the rho widget");
  const first = a.delegate("rho-one");
  await a.delegates.apply(a.started("rho-one", "Build the rho widget"));
  await first.assignment();
  expect((await first.todo("init", { items: ["Rho a", "Rho b"] })).failed).toBeUndefined();
  await a.delegates.apply({ type: "ranTool", id: "rho-one" });
  await a.delegates.apply({ type: "exited", id: "rho-one", outcome: "completed" });
  await a.delegates.apply(a.started("rho-two", "Build the rho widget"));
  await deleteIssue((await childRef(ref, "Rho a")));
  await a.delegates.apply({ type: "exited", id: "rho-two", outcome: "completed" });
  expect((await show(ref)).issue.metadata[DELEGATE.subagent]).toBeUndefined();
  expect((await show(await childRef(ref, "Rho b"))).issue.metadata.teammate).toBe("mate-rho-one");
});

test("a spawn's Kata task line makes a plan item under its phase and binds it; the same run and title make no second item", async () => {
  const a = lead(); const parent = await a.plan(["Lead step"]);
  const text = "Do the port.\nKata task: Port module alpha\nThen report.";
  await a.delegates.apply(a.started("m1", text, { run: "wf_m", itemPhase: "Workflow: research" }));
  const made = (await show(parent)).children.filter((c: any) => c.title === "Port module alpha");
  expect(made).toHaveLength(1);
  expect(made[0].metadata["todo.phase"]).toBe("Workflow: research");
  const ref = qref(made[0]);
  expect(await a.delegate("m1").assignment()).toContain(ref);
  expect((await show(ref)).issue.metadata[DELEGATE.subagent]).toBe("m1");
  const line = (await a.view()).text as string;
  expect(line).toContain('Workflow run wf_m added 1 plan item under phase "Workflow: research"');
  await a.delegates.apply({ type: "exited", id: "m1", outcome: "completed" });
  await a.delegates.apply(a.started("m2", text, { run: "wf_m", itemPhase: "Workflow: research" }));
  expect((await show(parent)).children.filter((c: any) => c.title === "Port module alpha")).toHaveLength(1);
});

test("a Kata task line with a new title next to an item's quoted title makes its own item and leaves the quoted one", async () => {
  const a = lead(); const parent = await a.plan(["Build the mu widget", "Lead step"]);
  const ref = await childRef(parent, "Build the mu widget");
  await a.delegates.apply(a.started("mu", 'Work on "Build the mu widget".\nKata task: Something else'));
  expect(await a.delegate("mu").assignment()).not.toContain(ref);
  expect((await show(parent)).children.map((c: any) => c.title).sort()).toEqual(["Build the mu widget", "Lead step", "Something else"]);
});

test("a Kata task line naming a closed item runs untracked with that item as context, and the lead is told once", async () => {
  const a = lead(); const parent = await a.plan(["Build the xi widget", "Lead step"]);
  const ref = await childRef(parent, "Build the xi widget");
  expect((await a.core.todo.apply(a.ctx, "done", { task: "Build the xi widget", message: MESSAGE, evidence: EVIDENCE })).failed).toBeUndefined();
  await a.delegates.apply(a.started("xi", "Kata task: Build the xi widget"));
  const lines = ((await a.view()).text as string).split("\n").filter(l => l.includes("names") && l.includes("is closed"));
  expect(lines).toHaveLength(1);
  expect(lines[0]).toContain(`kata reopen ${ref}`);
  expect(await a.delegate("xi").assignment()).toContain("no Kata issue");
  expect(((await a.view()).text as string)).not.toContain("is closed, so it ran untracked");
  expect((await show(parent)).children.filter((c: any) => c.title === "Build the xi widget")).toHaveLength(1);
});

test("every spawn whose Kata task line names a closed item is told", async () => {
  const a = lead(); await a.plan(["Build the omicron widget", "Lead step"]);
  expect((await a.core.todo.apply(a.ctx, "done", { task: "Build the omicron widget", message: MESSAGE, evidence: EVIDENCE })).failed).toBeUndefined();
  for (const name of ["first", "second"]) {
    await a.delegates.apply(a.started(name, "Kata task: Build the omicron widget"));
    const told = ((await a.view()).text as string).split("\n").filter(l => l.includes("is closed"));
    expect(told).toHaveLength(1);
    expect(told[0]).toContain(`subagent ${name}`);
  }
});

test("a spawn that marks a closed item and quotes an open one is told it ran untracked", async () => {
  const a = lead(); const parent = await a.plan(["Build the pi widget", "Lead step"]);
  const closed = await childRef(parent, "Build the pi widget");
  expect((await a.core.todo.apply(a.ctx, "done", { task: "Build the pi widget", message: MESSAGE, evidence: EVIDENCE })).failed).toBeUndefined();
  await a.delegates.apply(a.started("quiet", `task: ${closed}. Unlike "Lead step".`));
  await a.delegates.apply({ type: "exited", id: "quiet", outcome: "completed" });
  expect((await a.view()).text as string).toContain("quiet ran untracked");
});

test("a run that already made the capped number of items by Kata task lines runs the next marker spawn untracked", async () => {
  const a = lead(); const parent = await a.plan(["Lead step"]);
  const records = Array.from({ length: RUN_CAP }, (_, i) => ({ id: `cap-${i}`, sessionId: `cap-${i}`, leadSessionId: a.id, leadTeammate: LEAD, teammate: `mate-cap-${i}`, state: "settled", run: "wf_cap", madeItem: { title: `T${i}`, phase: "P" }, exited: "completed" }));
  for (const r of records) a.store.put({ ...r, text: "" } as any);
  await a.delegates.apply(a.started("late", "Kata task: One more", { run: "wf_cap", itemPhase: "P" }));
  expect(await a.delegate("late").assignment()).toContain("no Kata issue");
  expect(((await a.view()).text as string)).toContain(`Workflow run wf_cap reached ${RUN_CAP} plan items`);
  expect((await show(parent)).children.some((c: any) => c.title === "One more")).toBe(false);
});

test("a run that already made the capped number of items runs its next default-tracked agent untracked", async () => {
  const a = lead(undefined, undefined, () => true); const parent = await a.plan(["Lead step"]);
  for (let i = 0; i < RUN_CAP; i++) a.store.put({ id: `capd-${i}`, sessionId: `capd-${i}`, leadSessionId: a.id, leadTeammate: LEAD, teammate: `mate-capd-${i}`, state: "settled", run: "wf_capd", madeItem: { title: `T${i}`, phase: "P" }, exited: "completed", text: "" } as any);
  await a.delegates.apply(a.started("late", "Look around.", { run: "wf_capd", itemPhase: "Workflow: capd", name: "late agent" }));
  expect(await a.delegate("late").assignment()).toContain("no Kata issue");
  expect(((await a.view()).text as string)).toContain(`Workflow run wf_capd reached ${RUN_CAP} plan items`);
  expect((await show(parent)).children.some((c: any) => c.title === "late agent")).toBe(false);
});

test("a default-tracked agent that names nothing gets an item; a host that never tracks, or an agent outside a run, gets none", async () => {
  const tracking = lead(undefined, undefined, () => true), plain = lead();
  const parent = await tracking.plan(["Lead step"]);
  await tracking.delegates.apply(tracking.started("auto", "Look around.", { run: "wf_auto", itemPhase: "Workflow: auto", name: "auto agent" }));
  await tracking.delegates.apply(tracking.started("solo", "Look around."));
  expect(await tracking.delegate("solo").assignment()).toContain("no Kata issue");
  const made = (await show(parent)).children.filter((c: any) => c.title === "auto agent");
  expect(made).toHaveLength(1);
  expect(made[0].metadata["todo.phase"]).toBe("Workflow: auto");
  expect(tracking.delegates.agent("auto")?.ref).toBe(qref(made[0]));
  const other = await plain.plan(["Lead step"]);
  await plain.delegates.apply(plain.started("never", "Look around.", { run: "wf_never", itemPhase: "Workflow: never", name: "never agent" }));
  expect(await plain.delegate("never").assignment()).toContain("no Kata issue");
  expect((await show(other)).children.some((c: any) => c.title === "never agent")).toBe(false);
});

test("an agent with no Workflow run makes its Kata task item in the plan's last phase", async () => {
  const a = lead(); const parent = await a.plan(["Lead step"]);
  await a.delegates.apply(a.started("solo", "Kata task: Solo job"));
  const made = (await show(parent)).children.find((c: any) => c.title === "Solo job");
  const lead1 = (await show(parent)).children.find((c: any) => c.title === "Lead step");
  expect(made.metadata["todo.phase"]).toBe(lead1.metadata["todo.phase"]);
  expect(((await a.view()).text as string)).toContain(`subagent solo added plan item "Solo job" (${qref(made)})`);
});

test("a Kata task line whose title matches an open item the text did not name binds that item and makes no duplicate", async () => {
  const a = lead(); const parent = await a.plan(["Lead step", "Other step"]);
  const ref = await childRef(parent, "Lead step");
  await a.delegates.apply(a.started("dup", "Kata task: Lead step"));
  expect((await show(parent)).children.filter((c: any) => c.title === "Lead step")).toHaveLength(1);
  expect(await a.delegate("dup").assignment()).toContain(ref);
});

test("a Kata task line whose title matches a blocked item leaves it blocked and the delegate untracked", async () => {
  const a = lead(); const parent = await a.plan(["Gate work", "Other step"]);
  const ref = await childRef(parent, "Gate work");
  expect((await a.core.todo.apply(a.ctx, "block", { task: "Gate work", message: "Waiting on review of the gate." })).failed).toBeUndefined();
  await a.delegates.apply(a.started("blk", "Kata task: Gate work"));
  expect(await a.delegate("blk").assignment()).toContain("no Kata issue");
  expect((await show(parent)).children.filter((c: any) => c.title === "Gate work")).toHaveLength(1);
  expect((await show(ref)).issue.metadata["todo.status"]).toBe("blocked");
});

test("taskMarker reads a line-start marker and trims a carriage return", () => {
  expect(taskMarker("Do it.\r\nKata task: Port module alpha\r\nThen report.")).toBe("Port module alpha");
  expect(taskMarker("see Kata task: Port module alpha")).toBeUndefined();
});

test("a Kata task line does not hide the refusal of another ticket the text marks as its task", async () => {
  const a = lead(); await a.plan(["Existing job", "Other step"]);
  const foreign = await ticketRef("Foreign ticket");
  await heldByAnotherDelegate(foreign, "other");
  await expectRejection(a.delegates.check([`task: ${foreign}\nKata task: Existing job`], undefined, undefined), /names more than one/);
});

// The agents of one Workflow run that share an item: the first holds it, each further one gets a child issue made when it is decided.
test("a spawn that reserved a child of an item whose holder was released since resolves again and takes the item itself", async () => {
  const a = lead(); await a.plan(["Build the sigma widget"]);
  const text = 'Complete "Build the sigma widget"';
  const [item] = await a.delegates.check([text], "sig-1", { run: "r1" });
  const [shared] = await a.delegates.check([text], "sig-2", { run: "r1" });
  expect(shared.shares).toBe(item.ref);
  a.delegates.release("sig-1");
  await a.delegates.apply(a.started("sig2", text, { call: "sig-2", run: "r1" }));
  expect(await a.delegate("sig2").assignment()).toContain(item.ref!);
  expect((await show(item.ref!)).issue.metadata[DELEGATE.subagent]).toBe("sig2");
  expect((await show(item.ref!)).children ?? []).toHaveLength(0);
});

const childRecords = (a: ReturnType<typeof lead>, item: string, made: boolean) => Array.from({ length: RUN_CAP }, (_, i) => ({ id: `cc-${i}`, sessionId: `cc-${i}`, leadSessionId: a.id, leadTeammate: LEAD, teammate: `mate-cc-${i}`, run: "wf_cc", text: "",
  ...(made ? { state: "settled", exited: "completed", pluginIssue: { kind: "child", shares: item, title: "Build the tau widget", key: `k${i}`, ref: `${PROJECT}#c${i}` } } : { state: "started", pluginIssue: { kind: "child", shares: item, title: "Build the tau widget", key: `k${i}` } }) }));

test("a run that made the capped number of children runs its next agent untracked, with the cap told once", async () => {
  const a = lead(); await a.plan(["Build the tau widget"]);
  const text = 'Complete "Build the tau widget"';
  const [item] = await a.delegates.check([text], "tau-0", { run: "wf_cc" });
  await a.delegates.apply(a.started("tau0", text, { call: "tau-0", run: "wf_cc" }));
  for (const r of childRecords(a, item.ref!, true)) a.store.put(r as any);
  await a.delegates.check([text], "tau-1", { run: "wf_cc" });
  await a.delegates.apply(a.started("tau1", text, { call: "tau-1", run: "wf_cc" }));
  expect(await a.delegate("tau1").assignment()).toContain("no Kata issue");
  const lines = ((await a.view()).text as string).split("\n").filter(l => l.includes(`reached ${RUN_CAP} plan items and child issues`));
  expect(lines).toHaveLength(1);
  expect((await show(item.ref!)).children ?? []).toHaveLength(0);
});

test("children still waiting to be made do not count against a run's cap", async () => {
  const a = lead(); await a.plan(["Build the tau widget"]);
  const text = 'Complete "Build the tau widget"';
  const [item] = await a.delegates.check([text], "tau-0", { run: "wf_cc" });
  await a.delegates.apply(a.started("tau0", text, { call: "tau-0", run: "wf_cc" }));
  for (const r of childRecords(a, item.ref!, false)) a.store.put(r as any);
  await a.delegates.check([text], "tau-1", { run: "wf_cc" });
  await a.delegates.apply(a.started("tau1", text, { call: "tau-1", run: "wf_cc" }));
  const made = ((await show(item.ref!)).children as any[]).map(c => qref(c));
  expect(made).toHaveLength(1);
  expect(await a.delegate("tau1").assignment()).toContain(made[0]);
});

test("a child whose agent ran a tool but whose assignment failed is dropped with a reason that does not say it ran none", async () => {
  const a = lead(); await a.plan(["Build the upsilon widget"]);
  const text = 'Complete "Build the upsilon widget"';
  const [item] = await a.delegates.check([text], "ups-1", { run: "r1" });
  await a.delegates.apply(a.started("ups1", text, { call: "ups-1", run: "r1" }));
  await a.delegates.check([text], "ups-2", { run: "r1" });
  fault.failing = args => args[0] === "claim";
  await a.delegates.apply(a.started("ups2", text, { call: "ups-2", run: "r1" }));
  fault.failing = undefined;
  const kids = (await show(item.ref!)).children as any[];
  expect(kids).toHaveLength(1);
  await a.delegates.apply({ type: "ranTool", id: "ups2" });
  await a.delegates.apply({ type: "exited", id: "ups2", outcome: "completed" });
  const child = `${PROJECT}#${kids[0].short_id}`;
  expect((await show(child)).issue.status).toBe("closed");
  const message = (await closesOf(kids[0].short_id))[0].payload.message as string;
  expect(message).not.toContain("before it ran a tool");
  expect(message).toContain("ran without this issue");
});

test("a child Kata made while the plugin lost the answer is dropped when its agent exits", async () => {
  const a = lead(); await a.plan(["Build the phi widget"]);
  const text = 'Complete "Build the phi widget"';
  const [item] = await a.delegates.check([text], "phi-1", { run: "r1" });
  await a.delegates.apply(a.started("phi1", text, { call: "phi-1", run: "r1" }));
  await a.delegates.check([text], "phi-2", { run: "r1" });
  fault.rewrite = (args, out) => { if (args[0] === "create") throw new Error("connection lost after the create"); return out; };
  await a.delegates.apply(a.started("phi2", text, { call: "phi-2", run: "r1" }));
  fault.rewrite = undefined;
  expect(await a.delegate("phi2").assignment()).toBeUndefined();
  const kids = (await show(item.ref!)).children as any[];
  expect(kids).toHaveLength(1);
  await a.delegates.apply({ type: "exited", id: "phi2", outcome: "completed" });
  const child = `${PROJECT}#${kids[0].short_id}`;
  expect((await show(child)).issue.status).toBe("closed");
  expect((await closesOf(kids[0].short_id))[0].payload.message as string).toContain("dropped with no work done");
  expect(((await show(item.ref!)).children as any[]).filter(k => k.status === "open")).toHaveLength(0);
  expect((await show(item.ref!)).children).toHaveLength(1);
  await a.delegates.apply({ type: "exited", id: "phi1", outcome: "completed" });
  const done = await a.core.todo.apply(a.ctx, "done", { task: "Build the phi widget", message: "Finished the phi widget and checked it with the fixture.", evidence: ["test:delegates fixture"] });
  expect(done.failed).toBeUndefined();
});

test("a child create Kata refused leaves no open child after its agent exits", async () => {
  const a = lead(); await a.plan(["Build the chi widget"]);
  const text = 'Complete "Build the chi widget"';
  const [item] = await a.delegates.check([text], "chi-1", { run: "r1" });
  await a.delegates.apply(a.started("chi1", text, { call: "chi-1", run: "r1" }));
  await a.delegates.check([text], "chi-2", { run: "r1" });
  fault.failing = args => args[0] === "create";
  await a.delegates.apply(a.started("chi2", text, { call: "chi-2", run: "r1" }));
  fault.failing = undefined;
  await a.delegates.apply({ type: "exited", id: "chi2", outcome: "completed" });
  for (const k of (await show(item.ref!)).children as any[]) expect((await show(`${PROJECT}#${k.short_id}`)).issue.status).toBe("closed");
});

test("a retry after the run's holder settled still drops the child Kata made while the answer was lost", async () => {
  const a = lead(); await a.plan(["Build the psi widget"]);
  const text = 'Complete "Build the psi widget"';
  const [item] = await a.delegates.check([text], "psi-1", { run: "r1" });
  await a.delegates.apply(a.started("psi1", text, { call: "psi-1", run: "r1" }));
  await a.delegates.check([text], "psi-2", { run: "r1" });
  fault.rewrite = (args, out) => { if (args[0] === "create") throw new Error("connection lost after the create"); return out; };
  await a.delegates.apply(a.started("psi2", text, { call: "psi-2", run: "r1" }));
  fault.rewrite = undefined;
  await a.delegates.apply({ type: "exited", id: "psi1", outcome: "completed" });
  await a.delegates.retryAssignment("psi2", { wake: false });
  const kids = (await show(item.ref!)).children as any[];
  expect(kids.filter(k => k.title !== "Build the psi widget")).toHaveLength(1);
  expect((await show(`${PROJECT}#${kids.find(k => k.title !== "Build the psi widget").short_id}`)).issue.status).toBe("closed");
});

test("a replay that hits a deleted child leaves nothing to drop and the exit still settles", async () => {
  const a = lead(); await a.plan(["Build the omega widget"]);
  const text = 'Complete "Build the omega widget"';
  const [item] = await a.delegates.check([text], "om-1", { run: "r1" });
  await a.delegates.apply(a.started("om1", text, { call: "om-1", run: "r1" }));
  await a.delegates.check([text], "om-2", { run: "r1" });
  fault.rewrite = (args, out) => { if (args[0] === "create") throw new Error("connection lost after the create"); return out; };
  await a.delegates.apply(a.started("om2", text, { call: "om-2", run: "r1" }));
  fault.rewrite = undefined;
  const kid = ((await show(item.ref!)).children as any[]).find(k => k.title !== "Build the omega widget");
  await deleteIssue(`${PROJECT}#${kid.short_id}`);
  await a.delegates.apply({ type: "exited", id: "om2", outcome: "completed" });
  expect(settled(a, "om2")).toBe(true);
});

test("a deleted orphan child whose replay is refused as a mismatch leaves nothing to drop", async () => {
  const a = lead(); await a.plan(["Build the rho widget"]);
  const text = 'Complete "Build the rho widget"';
  const [item] = await a.delegates.check([text], "rho-1", { run: "r1" });
  await a.delegates.apply(a.started("rho1", text, { call: "rho-1", run: "r1" }));
  await a.delegates.check([text], "rho-2", { run: "r1" });
  fault.rewrite = (args, out) => { if (args[0] === "create") throw new Error("connection lost after the create"); return out; };
  await a.delegates.apply(a.started("rho2", text, { call: "rho-2", run: "r1" }));
  fault.rewrite = undefined;
  const kid = ((await show(item.ref!)).children as any[]).find(k => k.title !== "Build the rho widget");
  await deleteIssue(`${PROJECT}#${kid.short_id}`);
  const record = a.store.get("rho2")!; record.pluginIssue!.title = "another title"; a.store.put(record as any);
  await a.delegates.apply({ type: "exited", id: "rho2", outcome: "completed" });
  expect(settled(a, "rho2")).toBe(true);
});

test("a drop that fails keeps the orphan unresolved, so the next try replays and drops it", async () => {
  const a = lead(); await a.plan(["Build the sigma widget"]);
  const text = 'Complete "Build the sigma widget"';
  const [item] = await a.delegates.check([text], "sg-1", { run: "r1" });
  await a.delegates.apply(a.started("sg1", text, { call: "sg-1", run: "r1" }));
  await a.delegates.check([text], "sg-2", { run: "r1" });
  fault.rewrite = (args, out) => { if (args[0] === "create") throw new Error("connection lost after the create"); return out; };
  await a.delegates.apply(a.started("sg2", text, { call: "sg-2", run: "r1" }));
  fault.rewrite = undefined;
  await a.delegates.apply({ type: "exited", id: "sg1", outcome: "completed" });
  fault.failing = args => args[0] === "close";
  await a.delegates.retryAssignment("sg2", { wake: false });
  fault.failing = undefined;
  expect(((await show(item.ref!)).children as any[]).filter(k => k.title !== "Build the sigma widget" && k.status === "open")).toHaveLength(1);
  await a.delegates.retryAssignment("sg2", { wake: false });
  const kids = ((await show(item.ref!)).children as any[]).filter(k => k.title !== "Build the sigma widget");
  expect(kids).toHaveLength(1);
  expect((await show(`${PROJECT}#${kids[0].short_id}`)).issue.status).toBe("closed");
});

async function orphanUnderDeletedItem(name: string, deleteChild: boolean) {
  const a = lead(); await a.plan([`Build the ${name} widget`, "Lead step"]);
  const text = `Complete "Build the ${name} widget"`;
  const [item] = await a.delegates.check([text], `${name}-1`, { run: "r1" });
  await a.delegates.apply(a.started(`${name}1`, text, { call: `${name}-1`, run: "r1" }));
  await a.delegates.check([text], `${name}-2`, { run: "r1" });
  fault.rewrite = (args, out) => { if (args[0] === "create") throw new Error("connection lost after the create"); return out; };
  await a.delegates.apply(a.started(`${name}2`, text, { call: `${name}-2`, run: "r1" }));
  fault.rewrite = undefined;
  const kid = ((await show(item.ref!)).children as any[]).find(k => k.title !== `Build the ${name} widget`);
  const child = `${PROJECT}#${kid.short_id}`;
  if (deleteChild) await deleteIssue(child);
  await deleteIssue(item.ref!);
  await a.delegates.apply({ type: "reported", id: `${name}2`, text: `Built the ${name} widget.` });
  await a.delegates.apply({ type: "exited", id: `${name}2`, outcome: "completed" });
  return { a, child, id: `${name}2` };
}

test("an orphan child whose item was deleted is still closed as dropped, and the settle finishes", async () => {
  const { a, child, id } = await orphanUnderDeletedItem("tau2", false);
  expect((await show(child)).issue.status).toBe("closed");
  expect((await closesOf(child.split("#")[1]))[0].payload.message as string).toContain("dropped with no work done");
  expect(settled(a, id)).toBe(true);
});

test("an orphan child deleted along with its item leaves nothing to drop, and the settle finishes", async () => {
  const { a, id } = await orphanUnderDeletedItem("upsi", true);
  expect(settled(a, id)).toBe(true);
});

// An agent that names nothing gets an item from its label, which the plugin settles (see `trackDelegates`).
const autoStart = (a: ReturnType<typeof lead>, id: string, extra: Record<string, unknown> = {}) =>
  a.delegates.apply(a.started(id, "Look around.", { run: "wf_auto", itemPhase: "Workflow: auto", name: `${id} label`, ...extra }));
const itemOf = async (parent: string, title: string) => ((await show(parent)).children as any[]).find(c => c.title === title);

test("a resumed agent that does nothing keeps the flag its failed run left on the item made from its label", async () => {
  const a = lead(undefined, undefined, () => true); const parent = await a.plan(["Lead step"]);
  await autoStart(a, "again");
  await a.delegates.used("again");
  await a.delegates.apply({ type: "exited", id: "again", outcome: "failed", reason: "boom" });
  const before = (await itemOf(parent, "again label")).metadata;
  expect(before["work.attention"]).toBe("stuck");
  await autoStart(a, "again");
  await a.delegates.apply({ type: "exited", id: "again", outcome: "ended" });
  const after = (await itemOf(parent, "again label")).metadata;
  expect(after["work.attention"]).toBe("stuck");
  expect(after["work.attention_msg"]).toBe(before["work.attention_msg"]);
  expect(after["todo.status"]).toBe(before["todo.status"]);
});

test("an item made from a label whose create answer was lost is replayed and dropped when its agent exits", async () => {
  const a = lead(undefined, undefined, () => true); const parent = await a.plan(["Lead step"]);
  fault.rewrite = (args, out) => { if (args[0] === "create") throw new Error("connection lost after the create"); return out; };
  await autoStart(a, "orph");
  fault.rewrite = undefined;
  expect(a.delegates.agent("orph")?.ref).toBeUndefined();
  const made = await itemOf(parent, "orph label");
  expect(made.status).toBe("open");
  await a.delegates.apply({ type: "exited", id: "orph", outcome: "completed" });
  const after = await itemOf(parent, "orph label");
  expect(after).toMatchObject({ status: "closed", closed_reason: "wontfix" });
  expect(((await show(parent)).children as any[]).filter(c => c.title === "orph label")).toHaveLength(1);
  expect(settled(a, "orph")).toBe(true);
});

test("an agent whose label looks like a ticket gets its item, also when only the settle makes it", async () => {
  const a = lead(undefined, undefined, () => true); const parent = await a.plan(["Lead step"]);
  await autoStart(a, "tkt", { name: "kata#ab12: review" });
  await a.delegates.apply({ type: "reported", id: "tkt", text: "Looked it over." });
  await a.delegates.apply({ type: "exited", id: "tkt", outcome: "completed" });
  expect(await itemOf(parent, "kata#ab12: review")).toBeDefined();
  expect(settled(a, "tkt")).toBe(true);
  // A record saved with its create asked and no ref: the settle makes the item.
  fault.rewrite = (args, out) => { if (args[0] === "create") throw new Error("connection lost after the create"); return out; };
  await autoStart(a, "lost", { name: "kata#cd34: audit" });
  fault.rewrite = undefined;
  await a.delegates.apply({ type: "exited", id: "lost", outcome: "completed" });
  expect(settled(a, "lost")).toBe(true);
});

test("a Kata task title that only looks like a ticket makes its item, and one of a renamed project is told", async () => {
  await kata(["projects", "create", "Late App", "--json"]);
  const a = lead(); const parent = await a.plan(["Lead step"]);
  await a.delegates.apply(a.started("doc", "Kata task: README.md#tests: rewrite the heading"));
  expect(await itemOf(parent, "README.md#tests: rewrite the heading")).toBeDefined();
  // An unknown name reads the list, which then lists the project about to be renamed.
  await a.core.todo.apply(a.ctx, "append", { items: ["Unchecked App#ab12: note it"] });
  await kata(["projects", "rename", "Late App", "Replay Source", "--json"]);
  await a.core.tools.result(a.ctx, { shell: { command: "kata projects rename 'Late App' 'Replay Source'", cwd: a.ctx.cwd }, content: "OK", details: { exitCode: 0 } });
  await a.delegates.apply(a.started("old", "Kata task: Late App#ab12: fix it"));
  expect((await a.view()).text).toContain('Kata lists no project "Late App"');
  expect(await itemOf(parent, "Late App#ab12: fix it")).toBeUndefined();
});

test("a Kata task title of a project the held list lacks is refused as a ticket, or as unread when the list cannot be read", async () => {
  const a = lead(); const parent = await a.plan(["Lead step"]);
  // An unknown name reads the list before the project exists.
  await a.core.todo.apply(a.ctx, "append", { items: ["Unchecked App#ab12: note it"] });
  await kata(["projects", "create", "claudetest", "--json"]);
  await a.delegates.apply(a.started("new", "Kata task: claudetest#ab12: fix it"));
  expect((await a.view()).text).toContain("claudetest#ab12, which is a ticket");
  fault.refuse = args => args[0] === "projects" && args[1] === "list" ? { code: 1, stdout: "", stderr: "list refused" } : undefined;
  await a.delegates.apply(a.started("dark", "Kata task: v2alpha#ef56: fix it"));
  fault.refuse = undefined;
  expect((await a.view()).text).toContain("v2alpha#ef56, which Kata cannot resolve");
  expect(await itemOf(parent, "claudetest#ab12: fix it")).toBeUndefined();
  expect(await itemOf(parent, "v2alpha#ef56: fix it")).toBeUndefined();
});

test("the lead's item with a Workflow label's text works the ticket", async () => {
  const a = lead(undefined, undefined, () => true); const parent = await a.plan(["Lead step"]);
  const ref = await ticketRef("Reviewed by hand");
  await autoStart(a, "same", { name: `${ref}: review` });
  const result = await a.core.todo.apply(a.ctx, "append", { items: [`${ref}: review`] });
  expect((result.view?.phases ?? []).flatMap(p => p.tasks).some(t => t.ticket && t.ref === ref)).toBe(true);
  expect(((await show(parent)).children as any[]).filter(c => c.title === `${ref}: review`)).toHaveLength(1);
});

test("an agent whose assignment failed after it ran tools has its report posted and its item closed as done, or blocked when it failed", async () => {
  const a = lead(undefined, undefined, () => true); const parent = await a.plan(["Lead step"]);
  fault.failing = args => args[0] === "meta" && args.includes(DELEGATE.subagent);
  await autoStart(a, "fa1"); await autoStart(a, "fa2");
  fault.failing = undefined;
  for (const id of ["fa1", "fa2"]) {
    expect(await a.delegate(id).assignment()).toBeUndefined();
    await a.delegates.apply({ type: "ranTool", id });
    await a.delegates.apply({ type: "reported", id, text: `${id} found it.` });
  }
  await a.delegates.apply({ type: "exited", id: "fa1", outcome: "completed" });
  await a.delegates.apply({ type: "exited", id: "fa2", outcome: "failed", reason: "boom" });
  const done = await itemOf(parent, "fa1 label"), blocked = await itemOf(parent, "fa2 label");
  expect(done).toMatchObject({ status: "closed", closed_reason: "done" });
  expect(blocked.status).toBe("open");
  expect((await show(`${PROJECT}#${blocked.short_id}`)).issue.metadata["todo.status"]).toBe("blocked");
  for (const c of [done, blocked]) expect(((await show(`${PROJECT}#${c.short_id}`)).comments ?? []).some((x: any) => x.body.includes("found it."))).toBe(true);
});

test("a stop with no tool and only the host's wording of it drops the item; a report the agent wrote itself is kept and closes it", async () => {
  const a = lead(undefined, undefined, () => true); const parent = await a.plan(["Lead step"]);
  await autoStart(a, "stp1"); await autoStart(a, "stp2");
  await a.delegates.apply({ type: "reported", id: "stp1", text: "Failed: aborted", synthetic: true });
  await a.delegates.apply({ type: "exited", id: "stp1", outcome: "aborted" });
  expect(await itemOf(parent, "stp1 label")).toMatchObject({ status: "closed", closed_reason: "wontfix" });
  await a.delegates.apply({ type: "reported", id: "stp2", text: "I read the files and found nothing." });
  await a.delegates.apply({ type: "exited", id: "stp2", outcome: "completed" });
  expect(await itemOf(parent, "stp2 label")).toMatchObject({ status: "closed", closed_reason: "done" });
});

test("an item dropped for no work is forgotten by its record, so a resumed agent is not given it", async () => {
  const a = lead(undefined, undefined, () => true); const parent = await a.plan(["Lead step"]);
  await autoStart(a, "res");
  await a.delegates.apply({ type: "exited", id: "res", outcome: "completed" });
  expect(await itemOf(parent, "res label")).toMatchObject({ closed_reason: "wontfix" });
  expect(a.delegates.agent("res")).toMatchObject({ ref: undefined, binding: undefined });
});

test("the plugin's close of an item with a child issue no agent of the run closes is not held: the item is flagged stuck and the lead told once", async () => {
  const a = lead(undefined, undefined, () => true); const parent = await a.plan(["Lead step"]);
  await autoStart(a, "held");
  const item = `${PROJECT}#${(await itemOf(parent, "held label")).short_id}`;
  await kata(["create", "--parent", item, "--body", "x", "--json", "--", "side issue"]);
  await a.delegates.apply({ type: "ranTool", id: "held" });
  await a.delegates.apply({ type: "reported", id: "held", text: "Finished the work." });
  await a.delegates.apply({ type: "exited", id: "held", outcome: "completed" });
  const first = (await a.view()).text as string;
  expect(first.split("\n").filter(l => l.includes("no agent of its run closes, so the plugin did not close it"))).toHaveLength(1);
  expect(first).not.toContain("holds its close");
  expect(first).not.toContain("was dropped");
  expect(((await a.view()).text as string).includes("did not close it")).toBe(false);
  const shown = await show(item);
  expect(shown.issue.status).toBe("open");
  expect(shown.issue.metadata["work.attention"]).toBe("stuck");
});

test("a restored agent whose item was being worked ends blocked with the session's end named, not a stop", async () => {
  const a = lead(undefined, undefined, () => true); const parent = await a.plan(["Lead step"]);
  await autoStart(a, "rst");
  await a.delegates.apply({ type: "ranTool", id: "rst" });
  const b = await resume(a);
  await b.view();
  const ref = `${PROJECT}#${(await itemOf(parent, "rst label")).short_id}`;
  const shown = await show(ref);
  expect(shown.issue.metadata["todo.status"]).toBe("blocked");
  expect(String(shown.issue.metadata["work.attention_msg"])).toContain("ended with the session");
});

test("a Workflow agent with a local plan runs untracked with the per-run line, and the launch line says so", async () => {
  const a = lead(undefined, undefined, () => true);
  fault.unreachable = () => true;
  await a.core.todo.apply(a.ctx, "init", { items: ["Local step"] });
  await autoStart(a, "loc");
  expect(a.delegates.agent("loc")?.ref).toBeUndefined();
  expect(a.workflow.advice(a.ctx)).toContain("untracked");
  fault.unreachable = undefined;
});

test("a close Kata's throttle refuses is held, kept out of the stop reminder, and retried with a --dry probe once its wait is over", async () => {
  const a = lead(undefined, undefined, () => true); const parent = await a.plan(["Lead step"]);
  await autoStart(a, "thr");
  const item = `${PROJECT}#${(await itemOf(parent, "thr label")).short_id}`;
  const calls: string[][] = [];
  fault.throttled = args => { if (args[0] !== "close" || args.includes("--dry")) { if (args[0] === "close") calls.push(args); return false; } calls.push(args); return calls.filter(c => !c.includes("--dry")).length === 1; };
  await a.delegates.apply({ type: "ranTool", id: "thr" });
  await a.delegates.apply({ type: "reported", id: "thr", text: "Finished the work." });
  await a.delegates.apply({ type: "exited", id: "thr", outcome: "completed" });
  expect((await show(item)).issue.status).toBe("open");
  expect(await a.core.todo.remind(a.ctx, [{ content: "thr label", status: "pending" }])).toBeUndefined();
  fault.skew = 3 * 60 * 60 * 1000;
  await a.view(); await a.view();
  fault.skew = undefined; fault.throttled = undefined;
  expect((await show(item)).issue).toMatchObject({ status: "closed", closed_reason: "done" });
  expect(calls.some(c => c.includes("--dry"))).toBe(true);
});

test("a restored agent that is woken again no longer carries the session's end as its exit", async () => {
  const a = lead(undefined, undefined, () => true); await a.plan(["Lead step"]);
  await autoStart(a, "wk");
  await a.delegates.apply({ type: "ranTool", id: "wk" });
  const b = await resume(a);
  await b.view();
  expect(b.delegates.agent("wk")?.ended).toBe(true);
  await b.delegates.apply(b.started("wk", "Try again.", { run: "wf_auto" }));
  expect(b.delegates.agent("wk")?.ended).toBe(false);
});

test("a Kata task line naming a removed item that was reopened binds that item", async () => {
  const a = lead(); const parent = await a.plan(["Build the psi widget", "Lead step"]);
  const ref = await childRef(parent, "Build the psi widget");
  expect((await a.core.todo.apply(a.ctx, "rm", { task: "Build the psi widget" })).failed).toBeUndefined();
  await kata(["reopen", ref, "--json"]);
  await a.delegates.apply(a.started("psi", "Kata task: Build the psi widget"));
  expect(await a.delegate("psi").assignment()).toContain(ref);
  const meta = (await show(ref)).issue.metadata;
  expect(meta.teammate).toBe("mate-psi");
  expect(meta["todo.removed"]).toBeUndefined();
  expect((await show(parent)).children.filter((c: any) => c.title === "Build the psi widget")).toHaveLength(1);
});
