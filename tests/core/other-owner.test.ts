import { expect, test } from "bun:test";
import { sessionParentKeys } from "../../core/model";
import { EVIDENCE, MESSAGE } from "../support/kata-fixture";
import { delegatesFixture } from "./delegates-fixture";

// What the plan does with an item somebody else holds (another actor, or another teammate of the same actor), and with a shared plan of two sessions.
const { lead, show, kata, childRef, fault } = delegatesFixture();
const SESSION = "todo.session";
const PARENT_SESSION = sessionParentKeys("omp").session;

type Lead = ReturnType<typeof lead>;
const call = (a: Lead, op: string, params: Record<string, unknown> = {}) => a.core.todo.apply(a.ctx, op, params);
const ok = async (a: Lead, op: string, params: Record<string, unknown> = {}) => {
  const result = await call(a, op, params);
  expect(result.failed, result.text).toBeFalsy();
  return result;
};
const giveTo = (ref: string, actor: string) => kata(["claim", ref, "--as", actor, "--force", "--json"]);
const issueOf = async (ref: string) => (await show(ref)).issue;
const proof = { message: MESSAGE, evidence: EVIDENCE };

// A lead with two items, the first of them given to `bob` after the plan was made.
async function given(...items: string[]) {
  const a = lead();
  const parent = await a.plan(items);
  const ref = await childRef(parent, items[0]!);
  await giveTo(ref, "bob");
  return { a, parent, ref };
}

test("an item another actor owns stays in the plan marked with its owner, and another item can be started", async () => {
  const a = lead();
  const parent = await a.plan(["Taken by bob", "Still mine"]);
  const ref = await childRef(parent, "Taken by bob");
  await giveTo(ref, "bob");
  const before = await issueOf(ref);
  expect((await ok(a, "view")).text).toMatch(/Taken by bob \(.*\) — owned by bob/);
  await ok(a, "start", { task: "Still mine" });
  expect((await issueOf(await childRef(parent, "Still mine"))).metadata["todo.status"]).toBe("in_progress");
  expect(await issueOf(ref)).toEqual(before);
});

test("auto-start passes over an item another actor owns", async () => {
  const { a, parent } = await given("Bob's first", "Next of mine");
  await ok(a, "init", { items: ["Bob's first", "Next of mine"] });
  expect((await issueOf(await childRef(parent, "Next of mine"))).metadata["todo.status"]).toBe("in_progress");
});

test("the stop reminder and a bare done leave another actor's item alone", async () => {
  const { a, parent, ref } = await given("Bob's reminder", "My reminder");
  await ok(a, "start", { task: "My reminder" });
  const reminder = await a.core.session.stop(a.ctx, []);
  expect(reminder).toContain("My reminder");
  expect(reminder).not.toContain("Bob's reminder");
  const rows = await a.core.todo.remind(a.ctx, [{ content: "Bob's reminder", status: "pending" }, { content: "My reminder", status: "in_progress" }]);
  expect(rows).toContain("My reminder");
  expect(rows).not.toContain("Bob's reminder");
  await ok(a, "done", proof);
  expect((await issueOf(await childRef(parent, "My reminder"))).status).toBe("closed");
  expect((await issueOf(ref)).status).toBe("open");
});

test("replacing the plan leaves another actor's item as it is, and the parent stays open until it is closed", async () => {
  const { a, parent, ref } = await given("Bob's leftover", "Old step");
  const before = await issueOf(ref);
  const replaced = await ok(a, "init", { replace: true, items: ["New step"] });
  expect(replaced.text).toContain("owned by bob");
  expect(await issueOf(ref)).toEqual(before);
  await ok(a, "done", { task: "New step", ...proof });
  expect((await issueOf(parent)).status).toBe("open");
});

test("a list that only leaves another actor's item out is accepted without replace", async () => {
  const { a, ref } = await given("Bob's omitted", "Kept step");
  const before = await issueOf(ref);
  await ok(a, "init", { items: ["Kept step"] });
  expect(await issueOf(ref)).toEqual(before);
});

test("done, drop and rm of another actor's item are refused naming its owner, without telling to close it", async () => {
  const { a, ref } = await given("Bob's refused", "Other step");
  const before = await issueOf(ref);
  for (const [op, params] of [["done", proof], ["done", {}], ["drop", { message: "not needed" }], ["rm", {}]] as const) {
    const refused = await call(a, op, { task: "Bob's refused", ...params });
    expect(refused.failed).toBeTruthy();
    expect(refused.text).toContain("bob");
    expect(refused.text).not.toContain("kata close");
  }
  expect(await issueOf(ref)).toEqual(before);
});

test("an item assigned back, or released, is an ordinary item again", async () => {
  const { a, ref } = await given("Given back", "Filler");
  await giveTo(ref, "lead-actor");
  expect((await ok(a, "view")).text).not.toContain("owned by");
  await giveTo(ref, "bob");
  await kata(["unassign", ref, "--json"]);
  expect((await ok(a, "view")).text).not.toContain("owned by");
  await ok(a, "done", { task: "Given back", ...proof });
  expect((await issueOf(ref)).status).toBe("closed");
});

test("another teammate's item of the same actor is somebody else's", async () => {
  const a = lead();
  const parent = await a.plan(["Mate's item", "My item"]);
  const ref = await childRef(parent, "Mate's item");
  await kata(["claim", ref, "--json"]);
  await kata(["meta", "set", ref, "teammate", "other-mate", "--json"]);
  expect((await ok(a, "view")).text).toContain("owned by lead-actor/other-mate");
});

test("a delegate's item is shown as delegated, not as somebody else's", async () => {
  const a = lead();
  await a.plan(["Delegated item", "Own item"]);
  await a.delegates.apply(a.started("worker", 'Do "Delegated item"'));
  const view = (await ok(a, "view")).text;
  expect(view).toContain("delegated");
  expect(view).not.toContain("owned by");
});

test("an actor Kata cannot name marks nothing as somebody else's", async () => {
  const { a } = await given("Unknown actor", "Plain");
  fault.refuse = args => args[0] === "status" ? { code: 1, stdout: "", stderr: "status unavailable" } : undefined;
  const fresh = lead({ entries: a.entries, id: a.id });
  expect((await ok(fresh, "view")).text).not.toContain("owned by");
});

test("init on a parent with another session's task waiting on a merge is accepted and leaves that task", async () => {
  const a = lead();
  const parent = await a.plan(["Waits for merge"]);
  await ok(a, "block", { task: "Waits for merge", reason: "PR open", evidence: ["pr:https://github.com/o/r/pull/1"] });
  const ref = await childRef(parent, "Waits for merge");
  const before = await issueOf(ref);
  const b = lead();
  await ok(b, "init", { ref: parent, items: ["A later step"] });
  expect(await issueOf(ref)).toEqual(before);
});

test("a takeover with a bad argument is refused before anything moves", async () => {
  const a = lead();
  const parent = await a.plan(["Crashed work"]);
  await ok(a, "start", { task: "Crashed work" });
  const b = lead();
  await ok(b, "init", { ref: parent, items: ["Crashed work"] });
  const ref = await childRef(parent, "Crashed work");
  for (const [op, params] of [["done", {}], ["done", { message: MESSAGE, evidence: ["docbank:"] }], ["done", { message: MESSAGE, evidence: ["no-change-audit:nothing to change", "docbank:/a.pdf"] }], ["block", { evidence: ["pr:not-a-url"] }], ["drop", { evidence: ["superseded-by:x#1", "duplicate-of:x#2"] }]] as const) {
    expect((await call(b, op, { task: "Crashed work", takeover: true, ...params })).failed).toBeTruthy();
    expect((await issueOf(ref)).metadata[SESSION]).toBe(a.id);
    expect((await issueOf(parent)).metadata[PARENT_SESSION]).toBe(a.id);
    expect((await show(ref)).comments ?? []).toEqual([]);
  }
});

test("the session that took over ends first and the last one to end closes the finished parent", async () => {
  const a = lead();
  const parent = await a.plan(["First session's", "Passed on"]);
  await ok(a, "start", { task: "Passed on" });
  const b = lead();
  await ok(b, "init", { ref: parent, items: ["First session's", "Passed on"] });
  await ok(b, "done", { task: "Passed on", takeover: true, ...proof });
  await b.core.session.shutdown(b.ctx);
  expect((await issueOf(parent)).status).toBe("open");
  await ok(a, "done", { task: "First session's", ...proof });
  await a.core.session.shutdown(a.ctx);
  expect((await issueOf(parent)).status).toBe("closed");
});

test("an item somebody else finished never blocks a later init or a replaced plan, and is left as it is", async () => {
  const { a, parent, ref } = await given("Bob finished", "My own");
  await kata(["close", ref, "--done", "--message", MESSAGE, ...EVIDENCE.flatMap(e => ["--evidence", e]), "--as", "bob", "--json"]);
  const before = await issueOf(ref);
  await ok(a, "init", { replace: true, items: ["Next round"] });
  expect((await issueOf(await childRef(parent, "Next round"))).status).toBe("open");
  await ok(a, "init", { ref: parent, replace: true, items: ["Another round"] });
  expect(await issueOf(ref)).toEqual(before);
});

test("the first of two sessions to end marks nothing on a parent the other still works", async () => {
  const a = lead();
  const parent = await a.plan(["Kept by the first", "Passed to the second"]);
  await ok(a, "start", { task: "Kept by the first" });
  const b = lead();
  await ok(b, "init", { ref: parent, items: ["Kept by the first", "Passed to the second"] });
  await ok(b, "start", { task: "Passed to the second", takeover: true });
  await a.core.session.shutdown(a.ctx);
  const shown = await show(parent);
  expect(JSON.stringify(shown.labels ?? [])).not.toContain("needs-review");
  expect(shown.issue.metadata["work.attention"]).not.toBe("needs-human");
});

test("a session's end writes nothing on an item somebody else took over", async () => {
  const a = lead();
  const parent = await a.plan(["Taken while started"]);
  await ok(a, "start", { task: "Taken while started" });
  const ref = await childRef(parent, "Taken while started");
  await giveTo(ref, "bob");
  const before = await issueOf(ref);
  await a.core.session.shutdown(a.ctx);
  expect(await issueOf(ref)).toEqual(before);
});

test("a plain init that leaves out another session's item says to keep it, not to replace", async () => {
  const a = lead();
  const parent = await a.plan(["Held by the first"]);
  await ok(a, "start", { task: "Held by the first" });
  const b = lead();
  const refused = await call(b, "init", { ref: parent, items: ["Something else"] });
  expect(refused.failed).toBeTruthy();
  expect(refused.text).toContain("another session started");
  expect(refused.text).not.toContain("replace: true");
});

test("starting a title somebody else holds suggests a title of one's own", async () => {
  const { a } = await given("Shared title", "Filler step");
  await ok(a, "append", { items: ["Shared title"] });
  const refused = await call(a, "start", { task: "Shared title" });
  expect(refused.failed).toBeTruthy();
  expect(refused.text).toContain("bob");
  expect(refused.text).toContain("another title");
});

test("a removed item reopened and now somebody else's, or another session's, is listed with its mark left alone", async () => {
  const a = lead();
  const parent = await a.plan(["Cut then bob's", "Cut then theirs", "Stays"]);
  const [bobs, theirs] = [await childRef(parent, "Cut then bob's"), await childRef(parent, "Cut then theirs")];
  await ok(a, "rm", { task: "Cut then bob's" });
  await ok(a, "rm", { task: "Cut then theirs" });
  for (const ref of [bobs, theirs]) await kata(["reopen", ref, "--json"]);
  await giveTo(bobs, "bob");
  await kata(["meta", "set", theirs, SESSION, "another-session", "--json"]);
  const before = [await issueOf(bobs), await issueOf(theirs)];
  const view = (await ok(a, "view")).text;
  expect(view).toMatch(/Cut then bob's \(.*\) — owned by bob/);
  expect(view).toContain("Cut then theirs");
  expect([await issueOf(bobs), await issueOf(theirs)]).toEqual(before);
});
