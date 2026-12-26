import type { Delegates } from "../../core/delegates";
import { expect, test } from "bun:test";
import { delegatesFixture } from "./delegates-fixture";
import { EVIDENCE, MESSAGE } from "../support/kata-fixture";
import { internalFailure, revisionConflict } from "../support/kata-errors";
import { testKataMeets } from "../support/kata-version";

// The `todo` ops `step` and `tick`, which write an item's Kata checklist. A test that lets a write through needs the `kata checklist`
// command; one that ends before any write also runs on an older Kata, which is told it is new enough.
const { lead, show, kata, run, cwd, resume, ticketRef, childRef, fault, heldByAnotherDelegate } = delegatesFixture();
const writes = test.skipIf(!testKataMeets("0.29.0"));

type Lead = ReturnType<typeof lead>;
type Step = { id: string; text: string; done: boolean };
const call = (a: Lead, op: string, params: Record<string, unknown> = {}) => a.core.todo.apply(a.ctx, op, params);
const ok = async (a: Lead, op: string, params: Record<string, unknown> = {}) => {
  const result = await call(a, op, params);
  expect(result.failed, result.text).toBeFalsy();
  return result;
};
const id = (i: number) => `01ARZ3NDEKTSV4RRFFQ69G5FA${i}`;
// Kata checks only the shape of a checklist written as metadata, so a Kata without the `checklist` command holds one too.
const setSteps = (ref: string, ...steps: [string, boolean][]) =>
  kata(["meta", "set", ref, "checklist", JSON.stringify(steps.map(([text, done], i) => ({ id: id(i), text, done }))), "--json-value", "--json"]);
const stepsOn = async (ref: string): Promise<Step[]> => (await show(ref)).issue.metadata?.checklist ?? [];
const states = async (ref: string) => (await stepsOn(ref)).map(step => [step.text, step.done]);

// Answers the version probe with `version`; set before the lead's first call, which is when it asks.
const asVersion = (version: string) => {
  fault.rewrite = (args, out) => args[0] === "version" ? { ...out, stdout: JSON.stringify({ kata_api_version: 1, version }) } : out;
};
const newEnough = () => { if (!testKataMeets("0.29.0")) asVersion("0.29.0"); };
// The `checklist` writes made from now on.
const checklistCalls = () => {
  const made: string[][] = [];
  fault.holding = async args => { if (args[0] === "checklist") made.push(args); };
  return made;
};
// A plan of one item in progress, and its issue.
const working = async (title: string, ...steps: [string, boolean][]) => {
  const a = lead();
  const parent = await a.plan([title]);
  const ref = await childRef(parent, title);
  if (steps.length) await setSteps(ref, ...steps);
  return { a, parent, ref };
};

writes("step and tick without a task write to the item in progress, and the answer shows the new count", async () => {
  const { a, ref } = await working("Default item");
  const added = await ok(a, "step", { items: ["Add a test", "Fix the docs"] });
  expect(added.text).toContain("Default item");
  expect(added.text).toContain("steps 0/2");
  expect(added.text).toContain("      - Add a test\n      - Fix the docs");
  const ticked = await ok(a, "tick", { items: ["Add a test"] });
  expect(ticked.text).toContain("steps 1/2");
  expect(await states(ref)).toEqual([["Add a test", true], ["Fix the docs", false]]);
});

test("step without a task is refused when no item, or more than one, is in progress", async () => {
  newEnough();
  const a = lead();
  const parent = await a.plan(["First of two", "Second of two"]);
  // Another lead on the plan starts the second item, beside the one the first lead has in progress.
  const b = lead();
  await ok(b, "init", { ref: parent, items: ["First of two", "Second of two"] });
  await kata(["meta", "unset", await childRef(parent, "Second of two"), "todo.session", "--json"]);
  await ok(b, "start", { task: "Second of two" });
  const made = checklistCalls();
  const several = await call(b, "step", { items: ["Anything"] });
  expect(several.failed).toBeTruthy();
  expect(several.text).toContain("Several tasks are in progress");
  expect((await call(b, "tick", { task: " ", items: ["Anything"] })).notice).toContain("or leave it out to mean the task in progress");
  const idle = lead();
  await idle.plan(["Waiting item"]);
  await ok(idle, "block", { task: "Waiting item", reason: "waiting" });
  const none = await call(idle, "tick", { items: ["Anything"] });
  expect(none.failed).toBeTruthy();
  expect(none.text).toContain("Name the task");
  expect(made).toEqual([]);
});

test("step and tick with missing or blank items are refused and write nothing", async () => {
  newEnough();
  const { a, ref } = await working("Blank items", ["Kept", false]);
  const made = checklistCalls();
  for (const op of ["step", "tick"]) {
    for (const params of [{}, { task: "Blank items" }, { items: [] }, { items: ["  "] }, { items: ["Kept", ""] }]) {
      const refused = await call(a, op, params);
      expect(refused.failed, JSON.stringify(params)).toBeTruthy();
      expect(refused.text).toContain("`items`");
    }
  }
  expect(made).toEqual([]);
  expect(await states(ref)).toEqual([["Kept", false]]);
});

test("a Kata older than 0.29.0 refuses step and tick before any write, naming both versions", async () => {
  asVersion("0.28.0");
  const { a, ref } = await working("Old Kata", ["Kept", false]);
  const made = checklistCalls();
  for (const op of ["step", "tick"]) {
    const refused = await call(a, op, { items: ["Kept"] });
    expect(refused.failed).toBeTruthy();
    expect(refused.text).toContain("0.29.0");
    expect(refused.text).toContain("0.28.0");
    expect(refused.notice).toContain("restart this session");
  }
  expect(made).toEqual([]);
  expect(await states(ref)).toEqual([["Kept", false]]);
});

test("a session-local plan refuses step and tick before any write", async () => {
  fault.unreachable = () => true;
  const a = lead();
  await a.plan(["Local only"]).catch(() => undefined);
  const made = checklistCalls();
  for (const op of ["step", "tick"]) {
    const refused = await call(a, op, { items: ["Anything"] });
    expect(refused.failed).toBeTruthy();
    expect(refused.text).toContain("until Kata is reachable");
  }
  expect(made).toEqual([]);
});

test("an item a delegate holds, another session holds or somebody else owns is refused before any write", async () => {
  newEnough();
  const cases: [string, (ref: string) => Promise<unknown>, (op: string) => RegExp][] = [
    ["Item of a subagent", ref => heldByAnotherDelegate(ref, "other"), () => /Kata task \S+ is delegated\. Its subagent must manage and close it\./],
    ["Item of a session", ref => kata(["meta", "set", ref, "todo.session", "another-session", "--json"]), op => new RegExp(`start the item with takeover: true, then send ${op} again`)],
    ["Item of a person", ref => kata(["assign", ref, "somebody-else", "--json"]), () => /no work metadata was written/],
  ];
  for (const [title, hold, why] of cases) {
    const { a, ref } = await working(title, ["Kept", false]);
    await hold(ref);
    const made = checklistCalls();
    for (const [op, items] of [["step", ["New"]], ["tick", ["Kept"]]] as const) {
      const refused = await call(a, op, { task: title, items });
      expect(refused.failed, refused.text).toBeTruthy();
      expect(refused.notice).toMatch(why(op));
    }
    expect(made).toEqual([]);
    expect(await states(ref)).toEqual([["Kept", false]]);
  }
});

// A spawn's check has reserved the items it names; no subagent has started on them yet.
const reserve = (a: Lead, ...titles: string[]) => Promise.all(titles.map(title => a.delegates.check([`Complete "${title}"`], `reserve-${title}`, undefined)));
const being = (ref: string) => `A subagent is being started on Kata task ${ref}. Try again once that call has ended.`;
const issueOf = async (ref: string) => (await show(ref)).issue;
// What a write of a plan op changes on an item.
const written = async (ref: string) => { const { status, revision, metadata } = await issueOf(ref); return { status, revision, metadata }; };
const twoItems = async (first: string, second: string) => {
  const a = lead();
  const parent = await a.plan([first, second]);
  return { a, first: await childRef(parent, first), second: await childRef(parent, second) };
};

test("an item a delegate has only reserved refuses step, tick, done, drop, block, unblock and rm, and nothing is written", async () => {
  newEnough();
  const { a, ref } = await working("Reserved item", ["Kept", false]);
  await reserve(a, "Reserved item");
  const before = await written(ref), made = checklistCalls();
  const ops: [string, Record<string, unknown>][] = [["step", { items: ["New"] }], ["tick", { items: ["Kept"] }], ["done", { message: MESSAGE, evidence: EVIDENCE }], ["drop", { message: "No longer needed." }], ["block", { reason: "waiting" }], ["unblock", {}], ["rm", {}]];
  for (const [op, params] of ops) {
    const refused = await call(a, op, { task: "Reserved item", ...params });
    expect(refused.failed, op).toBeTruthy();
    expect(refused.notice, op).toContain(being(ref));
  }
  expect(made).toEqual([]);
  expect(await written(ref)).toEqual(before);
});

test("start of a reserved item succeeds, writes nothing, says its subagent starts it and sends no other item back", async () => {
  const { a, first, second } = await twoItems("Running beside", "Reserved to start");
  await reserve(a, "Reserved to start");
  const before = [await written(first), await written(second)];
  const started = await ok(a, "start", { task: "Reserved to start" });
  expect(started.text).toContain('"Reserved to start" is left as it is: the subagent being started on it starts it.');
  expect([await written(first), await written(second)]).toEqual(before);
});

test("starting another item leaves a reserved item in progress as it is", async () => {
  const { a, first, second } = await twoItems("Reserved while running", "Started instead");
  await reserve(a, "Reserved while running");
  const before = await written(first);
  await ok(a, "start", { task: "Started instead" });
  expect(await written(first)).toEqual(before);
  expect((await issueOf(second)).metadata["todo.status"]).toBe("in_progress");
});

test("auto-start passes a reserved item over and starts the one after it", async () => {
  const a = lead();
  const parent = await a.plan(["Finished first", "Reserved next", "Started after"]);
  await reserve(a, "Reserved next");
  const reserved = await childRef(parent, "Reserved next"), before = await written(reserved);
  await ok(a, "done", { task: "Finished first", message: MESSAGE, evidence: EVIDENCE });
  expect(await written(reserved)).toEqual(before);
  expect((await issueOf(await childRef(parent, "Started after"))).metadata["todo.status"]).toBe("in_progress");
});

test("a done of several items with one reserved is refused whole, and so is an init that would replace a reserved item away", async () => {
  const { a, first, second } = await twoItems("Free of a spawn", "Held by a spawn");
  await reserve(a, "Held by a spawn");
  const before = [await written(first), await written(second)];
  const several = await call(a, "done", { phase: "Tasks", message: MESSAGE, evidence: EVIDENCE });
  expect(several.failed).toBeTruthy();
  expect(several.notice).toContain(being(second));
  const replaced = await call(a, "init", { items: ["Free of a spawn"], replace: true });
  expect(replaced.failed).toBeTruthy();
  expect(replaced.notice).toContain(`init refused: A subagent is being started on ${second}.`);
  expect([await written(first), await written(second)]).toEqual(before);
});

test("a done with no task never closes another item than a reserved one the lead is on", async () => {
  const a = lead();
  const parent = await a.plan(["The lead's own", "Started beside it"]);
  const done = () => call(a, "done", { message: MESSAGE, evidence: EVIDENCE });
  const reserved = await childRef(parent, "The lead's own"), other = await childRef(parent, "Started beside it");
  await reserve(a, "The lead's own");
  expect((await done()).notice).toContain(being(reserved));
  await ok(a, "start", { task: "Started beside it" });
  const refused = await done();
  expect(refused.failed).toBeTruthy();
  expect(refused.notice).toContain("Several tasks are in progress");
  expect((await issueOf(other)).status).toBe("open");
});

test("start of a reserved ticket item says its subagent starts it; block and drop are refused", async () => {
  const ticket = await ticketRef("A ticket a spawn takes");
  const a = lead();
  const title = `${ticket}: build it`;
  await a.plan(["Beside that ticket", title]);
  await a.delegates.check([`Work ${ticket}`], "reserve-ticket-start", undefined);
  const before = await written(ticket);
  expect((await ok(a, "start", { task: title })).text).toContain("the subagent being started on it starts it");
  for (const [op, params] of [["block", { reason: "waiting" }], ["drop", { message: "No longer needed." }]] as const)
    expect((await call(a, op, { task: title, ...params })).notice, op).toContain(`being started on Kata ticket ${ticket}`);
  expect(await written(ticket)).toEqual(before);
});

test("the view does not call an item another session holds reserved", async () => {
  const { a, ref } = await working("Held, then reserved");
  await reserve(a, "Held, then reserved");
  await kata(["meta", "set", ref, "todo.session", "another-session", "--json"]);
  const view = (await a.view()).view!;
  expect("phases" in view && view.phases[0]!.tasks[0]).not.toHaveProperty("reserved");
});

// What the core asks of its delegates and the hosts' own interface leaves out.
const innerOf = (a: ReturnType<typeof lead>) => a.delegates as unknown as Pick<Delegates, "reserves">;

test("a takeover start answers from one reading of the reservation, also when the spawn ends during the takeover", async () => {
  const { a, ref } = await working("Ends during a takeover");
  await reserve(a, "Ends during a takeover");
  await kata(["meta", "set", ref, "todo.session", "another-session", "--json"]);
  await a.view();
  const inner = innerOf(a), reserves = inner.reserves;
  inner.reserves = held => {
    const answer = reserves(held);
    if (answer) a.delegates.release("reserve-Ends during a takeover");
    return answer;
  };
  expect((await ok(a, "start", { task: "Ends during a takeover", takeover: true })).text).toContain("starts it");
});

test("a reservation whose check finished after its agent had ended is freed", async () => {
  const a = lead();
  const parent = await a.plan(["Aborted at once", "Lead step"]);
  const ref = await childRef(parent, "Aborted at once");
  const entered = Promise.withResolvers<void>(), held = Promise.withResolvers<void>();
  fault.holding = async args => { if (args[0] === "show") { entered.resolve(); await held.promise; } };
  const checking = a.delegates.check(['Complete "Aborted at once"'], "aborted-call", undefined);
  await entered.promise;
  const starting = a.delegates.apply(a.started("aborted", 'Complete "Aborted at once"', { call: "aborted-call" }));
  const exiting = a.delegates.apply({ type: "exited", id: "aborted", outcome: "aborted" });
  fault.holding = undefined;
  held.resolve();
  await Promise.all([checking, starting, exiting]);
  expect(innerOf(a).reserves(ref)).toBe(false);
});

test("an owed close waits out a reservation and is not given up for it", async () => {
  const { a, ref } = await working("Owed close");
  fault.throttled = args => args[0] === "close";
  await call(a, "done", { task: "Owed close", message: MESSAGE, evidence: EVIDENCE });
  fault.throttled = undefined;
  await reserve(a, "Owed close");
  const drainAt = async (minutes: number) => { fault.skew = minutes * 60_000; await a.core.session.settle(a.ctx); };
  for (const minutes of [20, 40, 60]) await drainAt(minutes);
  expect((await issueOf(ref)).status).toBe("open");
  a.delegates.release("reserve-Owed close");
  await drainAt(80);
  expect((await issueOf(ref)).status).toBe("closed");
});

test("rm of a reserved ticket item is allowed, as for a delegated one", async () => {
  const ticket = await ticketRef("A reserved ticket");
  const a = lead();
  await a.plan(["Beside the reserved ticket", `${ticket}: fix it`]);
  await a.delegates.check([`Work ${ticket}`], "reserve-ticket", undefined);
  expect((await call(a, "done", { task: `${ticket}: fix it`, message: MESSAGE, evidence: EVIDENCE })).notice).toContain(`being started on Kata ticket ${ticket}`);
  await ok(a, "rm", { task: `${ticket}: fix it` });
  expect((await issueOf(ticket)).status).toBe("open");
});

test("somebody else's reserved item gets the ownership refusal, also with a takeover asked for", async () => {
  const { a, ref } = await working("Owned elsewhere");
  await kata(["assign", ref, "somebody-else", "--json"]);
  await a.view();
  await reserve(a, "Owned elsewhere");
  for (const takeover of [false, true]) {
    const refused = await call(a, "done", { task: "Owned elsewhere", message: MESSAGE, evidence: EVIDENCE, takeover });
    expect(refused.notice).toContain("somebody-else");
    expect(refused.notice).not.toContain("being started");
  }
});

test("a takeover of a reserved item another session holds writes nothing", async () => {
  const { a, ref } = await working("Held by a session");
  // Another session takes the item after the spawn's check: its own check would refuse to reserve a held one.
  await reserve(a, "Held by a session");
  await kata(["meta", "set", ref, "todo.session", "another-session", "--json"]);
  await a.view();
  const before = await written(ref);
  expect((await call(a, "block", { task: "Held by a session", reason: "waiting" })).notice).not.toContain("being started");
  for (const [op, params] of [["done", { message: MESSAGE, evidence: EVIDENCE }], ["block", { reason: "waiting" }]] as const)
    expect((await call(a, op, { task: "Held by a session", takeover: true, ...params })).notice, op).toContain(being(ref));
  expect((await ok(a, "start", { task: "Held by a session", takeover: true })).text).toContain("starts it");
  expect(await written(ref)).toEqual(before);
});

test("a closed item is answered as not open and written to by neither op, and takeover is refused", async () => {
  newEnough();
  const { a, ref } = await working("Closed item", ["Kept", false]);
  const taking = await call(a, "step", { task: "Closed item", items: ["New"], takeover: true });
  expect(taking.notice).toContain("to take the item over, start it with takeover: true first");
  await ok(a, "done", { task: "Closed item", message: MESSAGE, evidence: EVIDENCE });
  const made = checklistCalls();
  for (const op of ["step", "tick"]) expect((await call(a, op, { task: "Closed item", items: ["Kept"] })).text).toContain('"Closed item" is');
  expect(made).toEqual([]);
  expect(await states(ref)).toEqual([["Kept", false]]);
});

writes("step does not add a text an open step has, but adds one only a done step has, and never claims", async () => {
  const { a, ref } = await working("Repeats", ["Add a test", false], ["Read the code", true]);
  await kata(["unassign", ref, "--json"]);
  const result = await ok(a, "step", { items: ["Add   a\ntest", "Read the code", "Read the code"] });
  expect(result.text).toContain("already a step of Repeats");
  expect(await states(ref)).toEqual([["Add a test", false], ["Read the code", true], ["Read the code", false]]);
  expect((await show(ref)).issue.owner).toBeFalsy();
});

writes("a step whose text starts with a dash is added as written", async () => {
  const { a, ref } = await working("Dashes");
  await ok(a, "step", { items: ["--json stays text", "-x"] });
  expect((await stepsOn(ref)).map(step => step.text)).toEqual(["--json stays text", "-x"]);
});

writes("tick takes a step's ID", async () => {
  const { a, ref } = await working("By ID", ["Same", false], ["Same", false]);
  await ok(a, "tick", { items: [id(1)] });
  expect((await stepsOn(ref)).map(step => step.done)).toEqual([false, true]);
});

writes("tick takes a step's text as the plan shows it: cut, escaped and without its box", async () => {
  const { a, ref } = await working("As shown", ["x".repeat(200), false], ["[ ] Use <b> tags", false]);
  const shown = (await a.view()).text.split("\n").filter(line => line.startsWith("      - ")).map(line => line.slice(8));
  expect(shown).toHaveLength(2);
  await ok(a, "tick", { items: shown });
  expect((await stepsOn(ref)).map(step => step.done)).toEqual([true, true]);
});

test("tick of a text two open steps have writes nothing and shows both IDs", async () => {
  newEnough();
  const { a, ref } = await working("Twins", ["Same", false], ["Same", false], ["Other", false]);
  const made = checklistCalls();
  const refused = await call(a, "tick", { items: ["Other", "Same"] });
  expect(refused.failed).toBeTruthy();
  expect(refused.text).toContain(id(0));
  expect(refused.text).toContain(id(1));
  expect(made).toEqual([]);
  expect((await stepsOn(ref)).map(step => step.done)).toEqual([false, false, false]);
});

test("tick of a step that is done already writes nothing and says so", async () => {
  newEnough();
  const { a } = await working("Ticked before", ["Read the code", true]);
  const made = checklistCalls();
  const result = await ok(a, "tick", { items: ["Read the code"] });
  expect(result.text).toMatch(/already done on Ticked before \([^)]+\): "Read the code"\./);
  expect(made).toEqual([]);
});

test("tick with one unknown text of several writes nothing and names the open steps", async () => {
  newEnough();
  const { a, ref } = await working("Unknown", ["Add a test", false], ["Fix the docs", false]);
  const made = checklistCalls();
  const refused = await call(a, "tick", { items: ["Add a test", "No such step"] });
  expect(refused.failed).toBeTruthy();
  expect(refused.text).toContain('"No such step"');
  expect(refused.text).toContain('its open steps are: "Add a test", "Fix the docs"');
  expect(made).toEqual([]);
  expect(await states(ref)).toEqual([["Add a test", false], ["Fix the docs", false]]);
});

writes("a revision conflict is read again and tried once more, unless the step is done by then", async () => {
  const { a, ref } = await working("Conflicts", ["Still open", false], ["Done meanwhile", false]);
  const tried: string[] = [];
  fault.refuse = async args => {
    if (args[0] !== "checklist" || tried.includes(args[3]!)) return;
    tried.push(args[3]!);
    if (args[3] === id(1)) await setSteps(ref, ["Still open", true], ["Done meanwhile", true]);
    return revisionConflict();
  };
  const made = checklistCalls();
  const result = await ok(a, "tick", { items: ["Still open", "Done meanwhile"] });
  expect(result.text).toMatch(/ticked on Conflicts \([^)]+\): "Still open"\./);
  expect(result.text).toMatch(/already done on Conflicts \([^)]+\): "Done meanwhile"\./);
  expect(made.map(args => args[3])).toEqual([id(0), id(0), id(1)]);
});

writes("a step reworded under a tick is not ticked when its text named it, and is when its ID did", async () => {
  const { a, ref } = await working("Reworded", ["By text", false], ["By id", false]);
  let renamed = false;
  fault.holding = async args => {
    if (args[0] !== "checklist" || renamed) return;
    renamed = true;
    await setSteps(ref, ["Other words", false], ["New words", false]);
  };
  const result = await ok(a, "tick", { items: ["By text", id(1)] });
  expect(result.text).toMatch(/no longer on Reworded \([^)]+\), not ticked: "By text"\./);
  expect(await states(ref)).toEqual([["Other words", false], ["New words", true]]);
});

writes("steps changed while an earlier one is ticked are not written: one ticked by then, one removed and one reworded", async () => {
  const { a, ref } = await working("Moved on", ["First", false], ["Ticked", false], ["Removed", false], ["Reworded", false]);
  const written: string[] = [];
  fault.holding = async args => {
    if (args[0] !== "checklist") return;
    written.push(args[3]!);
    if (written.length > 1) return;
    const now = [["First", false, 0], ["Ticked", true, 1], ["Other words", false, 3]].map(([text, done, i]) => ({ id: id(i as number), text, done }));
    await kata(["meta", "set", ref, "checklist", JSON.stringify(now), "--json-value", "--json"]);
  };
  const result = await ok(a, "tick", { items: ["First", "Ticked", "Removed", "Reworded"] });
  expect(written).toEqual([id(0), id(0)]);
  expect(result.text).toMatch(/ticked on Moved on \([^)]+\): "First"\./);
  expect(result.text).toMatch(/already done on Moved on \([^)]+\): "Ticked"\./);
  expect(result.text).toMatch(/no longer on Moved on \([^)]+\), not ticked: "Removed", "Reworded"\./);
});

writes("a step gone at the write is said so, and the others are still ticked", async () => {
  const { a, ref } = await working("Removed under it", ["Goes", false], ["Stays", false]);
  fault.holding = async args => {
    if (args[0] === "checklist" && args[3] === id(0)) await kata(["meta", "set", ref, "checklist", JSON.stringify([{ id: id(1), text: "Stays", done: false }]), "--json-value", "--json"]);
  };
  const result = await ok(a, "tick", { items: ["Goes", "Stays"] });
  expect(result.text).toMatch(/no longer on Removed under it \([^)]+\), not ticked: "Goes"\./);
  expect(await states(ref)).toEqual([["Stays", true]]);
});

writes("the answer to an add is lost: the step is there once", async () => {
  const { a, ref } = await working("Lost answer");
  let lost = false;
  fault.rewrite = (args, out) => {
    if (args[0] !== "checklist" || lost) return out;
    lost = true;
    return internalFailure("connection reset");
  };
  const result = await ok(a, "step", { items: ["Once"] });
  expect(result.text).toMatch(/added to Lost answer \([^)]+\): "Once"\./);
  expect(await states(ref)).toEqual([["Once", false]]);
});

writes("an add that failed without writing is sent again", async () => {
  const { a, ref } = await working("Failed add");
  let failed = false;
  fault.refuse = args => {
    if (args[0] !== "checklist" || failed) return undefined;
    failed = true;
    return revisionConflict();
  };
  await ok(a, "step", { items: ["Once"] });
  expect(await states(ref)).toEqual([["Once", false]]);
});

writes("Kata unreachable midway: what was written is said, and the call fails as other ops do", async () => {
  const { a, ref } = await working("Midway");
  let adds = 0;
  fault.holding = async args => { if (args[0] === "checklist") adds++; };
  fault.unreachable = () => adds >= 2;
  const result = await call(a, "step", { items: ["First", "Second", "Third"] });
  expect(result.failed).toBeTruthy();
  expect(result.text).toMatch(/added to Midway \([^)]+\): "First"\./);
  expect(result.text).toContain('Not tried: "Third".');
  fault.unreachable = undefined;
  expect(await states(ref)).toEqual([["First", false]]);
});

writes("a ticket item's step and tick edit the ticket's checklist", async () => {
  const ticket = await ticketRef("Ticket to edit");
  const a = lead();
  await a.plan([`${ticket}: wire it`, "Beside the edited ticket"]);
  await ok(a, "start", { task: `${ticket}: wire it` });
  await ok(a, "step", { items: ["On the ticket"] });
  await ok(a, "tick", { items: ["On the ticket"] });
  expect(await states(ticket)).toEqual([["On the ticket", true]]);
});

test("a ticket item whose ticket somebody else owns is refused before any write", async () => {
  newEnough();
  const ticket = await ticketRef("Somebody's ticket");
  await setSteps(ticket, ["Kept", false]);
  const a = lead();
  await a.plan([`${ticket}: wire it`, "Beside somebody's ticket"]);
  await kata(["assign", ticket, "somebody-else", "--json"]);
  const made = checklistCalls();
  const refused = await call(a, "tick", { task: `${ticket}: wire it`, items: ["Kept"] });
  expect(refused.failed).toBeTruthy();
  expect(refused.notice).toContain("no work metadata was written");
  expect(made).toEqual([]);
});

test("a ticket item whose ticket a delegate holds is refused before any write", async () => {
  newEnough();
  const ticket = await ticketRef("Delegate's ticket");
  await setSteps(ticket, ["Kept", false]);
  const a = lead();
  await a.plan([`${ticket}: wire it`, "Beside the delegate's ticket"]);
  await heldByAnotherDelegate(ticket, "other");
  const made = checklistCalls();
  for (const op of ["step", "tick"]) {
    const refused = await call(a, op, { task: `${ticket}: wire it`, items: ["Kept"] });
    expect(refused.failed, refused.text).toBeTruthy();
    expect(refused.notice).toContain("belongs to a delegate");
  }
  expect(made).toEqual([]);
  expect(await states(ticket)).toEqual([["Kept", false]]);
});

test("with Kata unreachable before any answer, the failure is not put on an old Kata", async () => {
  const ticket = await ticketRef("Ticket while down");
  const a = lead();
  await ok(a, "init", { items: [`${ticket}: wire it`] });
  fault.unreachable = () => true;
  const b = await resume(a);
  const refused = await call(b, "tick", { task: `${ticket}: wire it`, items: ["Anything"] });
  expect(refused.failed).toBeTruthy();
  expect(refused.text).not.toContain("needs Kata");
});

test("a subagent naming its assigned issue is pointed to the shell's checklist", async () => {
  newEnough();
  const a = lead();
  const ref = await childRef(await a.plan(["Build the step widget"]), "Build the step widget");
  await a.delegates.apply(a.started("stepper", "Build the step widget"));
  const refused = await a.delegate("stepper").todo("step", { task: ref, items: ["New"] });
  expect(refused.text).toContain("is your assigned issue");
  expect(refused.text).toContain("`kata checklist` in the shell edits its checklist.");
});

writes("an add that lands after the plugin looked again does not put the step there twice", async () => {
  const { a, ref } = await working("Late write");
  let late: string[] | undefined, held = false;
  fault.refuse = args => {
    if (args[0] !== "checklist" || held) return undefined;
    held = true;
    late = args;
    return internalFailure("killed");
  };
  fault.rewrite = async (args, out) => {
    if (args[0] !== "show" || !late) return out;
    const add = late;
    late = undefined;
    await run(add, cwd);
    return out;
  };
  const result = await call(a, "step", { items: ["Once"] });
  expect(result.failed, result.text).toBeTruthy();
  expect(result.notice).toContain("revision conflict");
  expect(result.text).toMatch(/failed on Late write \([^)]+\): "Once"\./);
  expect(await states(ref)).toEqual([["Once", false]]);
});

writes("a text another session adds meanwhile is not added twice, and is said to be there already", async () => {
  const { a, ref } = await working("Two writers");
  let added = false;
  fault.holding = async args => {
    if (args[0] !== "checklist" || !args.includes("Second") || added) return;
    added = true;
    await kata(["checklist", "add", ref, "--json", "--", "Second"]);
  };
  const result = await ok(a, "step", { items: ["First", "Second"] });
  expect(result.text).toMatch(/already a step of Two writers \([^)]+\), not added again: "Second"\./);
  expect(await states(ref)).toEqual([["First", false], ["Second", false]]);
});

writes("steps stop being written once somebody else takes the issue, and the rest are said not tried", async () => {
  const { a, ref } = await working("Taken midway");
  fault.holding = async args => {
    if (args[0] === "checklist" && args.includes("Second")) await kata(["assign", ref, "somebody-else", "--json"]);
  };
  const result = await call(a, "step", { items: ["First", "Second", "Third"] });
  expect(result.failed).toBeTruthy();
  expect(result.notice).toContain("nothing more was written");
  expect(result.text).not.toContain("no work metadata was written");
  expect(result.text).toMatch(/failed on Taken midway \([^)]+\): "Second"\./);
  expect(result.text).toContain('Not tried: "Third".');
  expect(await states(ref)).toEqual([["First", false]]);
});

writes("a tick whose answer is lost is said to be ticked", async () => {
  const { a, ref } = await working("Lost tick", ["Read the code", false]);
  fault.rewrite = (args, out) => args[0] === "checklist" ? internalFailure("connection reset") : out;
  const result = await ok(a, "tick", { items: ["Read the code"] });
  expect(result.text).toMatch(/ticked on Lost tick \([^)]+\): "Read the code"\./);
  expect(await states(ref)).toEqual([["Read the code", true]]);
});

test("tick of a text that steps which only look alike share writes nothing, a done one among them included", async () => {
  newEnough();
  const long = "x".repeat(100);
  const { a, ref } = await working("Look alike", ["Fix docs", false], ["[ ] Fix docs", false], [`${long}A`, true], [`${long}B`, false]);
  const shown = (await a.view()).text.split("\n").find(line => line.startsWith("      - x"))!.slice(8);
  const made = checklistCalls();
  for (const [items, ids] of [[["Fix docs"], [id(0), id(1)]], [[shown], [id(2), id(3)]]] as const) {
    const refused = await call(a, "tick", { items });
    expect(refused.failed, refused.text).toBeTruthy();
    for (const step of ids) expect(refused.notice).toContain(step);
  }
  expect(made).toEqual([]);
  expect((await stepsOn(ref)).map(step => step.done)).toEqual([false, false, true, false]);
});

writes("tick takes a text with double quotes as the plugin's refusal writes it", async () => {
  const { a, ref } = await working("Quoted", ['Say "hi"', false]);
  await ok(a, "tick", { items: ["Say 'hi'"] });
  expect((await stepsOn(ref)).map(step => step.done)).toEqual([true]);
});
