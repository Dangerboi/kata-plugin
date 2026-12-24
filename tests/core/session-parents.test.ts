import { expect, test } from "bun:test";
import { delegatesFixture } from "./delegates-fixture";
import { createLedger, openingLine } from "../../core/session-ledger";
import { sessionParentKeys } from "../../core/model";
import { LIMITS } from "../../core/limits";
import { labelNames, withBound } from "../support/kata-fixture";

// The automatic parent a session makes: the label every host's parent shares, its title, and what the session's end leaves of it.
const KEYS = sessionParentKeys("omp");
const COMMON = "kata-session-parent";
const { kata, show, commentsOf, sessionParents, closesOf, deleteIssue, childRef, lead, resume, cwd, fault } = delegatesFixture();
type Lead = ReturnType<typeof lead>;
const titleOf = async (parent: string) => (await show(parent)).issue.title as string;
// A prompt that takes back the end marks; a loaded machine must not cut the take-back at the prompt's `boundMs`.
const takeBack = (s: Lead) => withBound(LIMITS, 10_000, () => s.core.session.beforePrompt(s.ctx, {}));

// A parent an earlier version made: the host's label and markers, no common label, the fallback title.
async function earlierParent(a: Lead) {
  const ref = (await kata(["create", "Todo plan: tasks", "--force-new", "--label", KEYS.label, "--meta", `${KEYS.session}=${a.id}`, "--meta", `${KEYS.workspace}=${cwd}`, "--json"])).issue.short_id as string;
  await kata(["meta", "set", ref, KEYS.auto, "true", "--json-value", "--json"]);
  return ref;
}

test("every automatic parent carries the common label beside the host's", async () => {
  const a = lead(); const parent = await a.plan(["Label the parent"]);
  expect(labelNames(await show(parent))).toEqual(expect.arrayContaining([COMMON, KEYS.label]));
  const b = lead(); await b.view();
  await b.scout("label-scout", "Nothing to report.");
  const [made] = await sessionParents("omp", b.id, true);
  expect(labelNames(await show(made.qualified_id))).toContain(COMMON);
});

test("a parent's title comes from the lead's message, then the first plan task, then the first request's first line, never from `tasks`", async () => {
  const withMessage = lead();
  expect((await withMessage.core.todo.apply(withMessage.ctx, "init", { items: ["Second choice"], message: "Lead's own words" })).failed).toBeFalsy();
  const [named] = await sessionParents("omp", withMessage.id, true);
  expect(await titleOf(named.qualified_id)).toBe("Lead's own words");

  const task = lead();
  task.core.session.input("Fix the flaky login test");
  const byTask = await task.plan(["Reproduce the flake", "Fix it"]);
  expect(await titleOf(byTask)).toBe("Todo plan: Reproduce the flake");

  const request = lead();
  request.core.session.input("/clear\n\n  Fix the flaky login test  \nmore detail");
  request.core.session.input("A later request");
  await request.view();
  await request.scout("request-scout", "Nothing.");
  const [byRequest] = await sessionParents("omp", request.id, true);
  expect(await titleOf(byRequest.qualified_id)).toBe("Fix the flaky login test");

  const bare = lead(); await bare.view();
  await bare.scout("bare-scout", "Nothing.");
  const [fallback] = await sessionParents("omp", bare.id, true);
  expect(await titleOf(fallback.qualified_id)).toMatch(/^omp session [a-z0-9]{1,8}$/);
});

test("a parent's title cut inside an emoji drops the whole emoji", async () => {
  // "Todo plan: " and the text before the emoji leave one of the 120 units for its two.
  const text = "a".repeat(108), parent = await lead().plan([`${text}🚀 and more`]);
  expect(await titleOf(parent)).toBe(`Todo plan: ${text}`);
});

test.each([
  ["```\nTypeError: x is undefined\n```\nWhy does the build fail?", "TypeError: x is undefined"],
  ["```ts title\nconst a = 1;\n```", "const a = 1;"],
  ["~~~sh\nmake all\n~~~", "make all"],
  ["```npm test``` fails", "```npm test``` fails"],
  ["---\n***\n...\nThe cache is stale", "The cache is stale"],
  ["# Task\nMore", "Task"],
  ["###  Fix the build", "Fix the build"],
  ["- Fix the build", "Fix the build"],
  ["- [ ] Fix the build", "Fix the build"],
  ["1. [x] Fix the build", "Fix the build"],
  ["- [ ]\nFix the build", "Fix the build"],
  ["**Why does the build fail?**", "Why does the build fail?"],
  ["- __Fix the build__", "Fix the build"],
  ["**kwargs is ignored", "**kwargs is ignored"],
  ["**Build** and **test**", "**Build** and **test**"],
  ["2) Fix the build", "Fix the build"],
  ["> ## Fix the build", "Fix the build"],
  ["> ```\n> error: no space\n> ```", "error: no space"],
  ["#1234 is broken", "#1234 is broken"],
  ["-v fails", "-v fails"],
  ["1.5 is too slow", "1.5 is too slow"],
  ["Η μεταγλώττιση απέτυχε", "Η μεταγλώττιση απέτυχε"],
  ["/review\n# Plan", "Plan"],
  ["```\n```\n# \n- \n/clear", undefined],
  ["", undefined],
])("the request %j opens with the line %j", (request, line) => {
  expect(openingLine(request)).toBe(line);
});

test("the first request survives the ledger's save and load, keeps the first one, and is forgotten by a reset", () => {
  const ledger = createLedger(() => 0);
  ledger.input("/help");
  expect(ledger.opening).toBeUndefined();
  ledger.input("\n  Start with the schema\nthen more");
  ledger.input("Another request");
  expect(ledger.opening).toBe("Start with the schema");
  const saved = ledger.saved();
  expect(saved?.opening).toBe("Start with the schema");
  const loaded = createLedger(() => 0);
  loaded.load(saved);
  expect(loaded.opening).toBe("Start with the schema");
  loaded.reset();
  expect(loaded.opening).toBeUndefined();
});

test("a live session that touches a parent an earlier version made gives it the common label and its own title instead of the fallback", async () => {
  const a = lead(); const parent = await earlierParent(a);
  expect(labelNames(await show(parent))).not.toContain(COMMON);
  a.core.session.input("Migrate the billing exports");
  const appended = await a.core.todo.apply(a.ctx, "init", { items: ["Dump the tables"] });
  expect(appended.failed, appended.text).toBeFalsy();
  const view = await show(parent);
  expect(labelNames(view)).toContain(COMMON);
  expect(view.issue.title).toBe("Todo plan: Dump the tables");
  expect(view.children).toHaveLength(1);
  expect((await sessionParents("omp", a.id)).map(i => i.short_id)).toEqual([parent]);
});

test("a session that ends before it planned any task closes its parent as wontfix, saying so", async () => {
  const a = lead(); const parent = await a.plan(["Never kept"]);
  await deleteIssue(await childRef(parent, "Never kept"));
  await a.core.session.shutdown(a.ctx);
  const ended = await show(parent);
  expect(ended.issue).toMatchObject({ status: "closed", closed_reason: "wontfix" });
  expect((await closesOf(parent))[0].payload.message).toContain("session ended before it planned any task");
});

test("a session that ends with tasks open marks the parent for review, once, and the same session takes the marks back at its next prompt", async () => {
  const a = lead(); const parent = await a.plan(["Open alpha", "Open beta"]);
  await a.core.session.shutdown(a.ctx);
  await a.core.session.shutdown(a.ctx);
  const ended = await show(parent);
  expect(ended.issue.status).toBe("open");
  expect(labelNames(ended)).toContain("needs-review");
  expect(ended.issue.metadata).toMatchObject({ "work.attention": "needs-human", [KEYS.ended]: a.id, [KEYS.endedMarks]: "label,attention" });
  expect(ended.issue.metadata["work.attention_msg"]).toBeString();
  const notes = (await commentsOf(parent)).filter(c => c.includes("ended with 2 tasks still open"));
  expect(notes).toHaveLength(1);
  expect(notes[0]).toContain("Open alpha");
  expect(notes[0]).toContain("Open beta");

  const b = await resume(a);
  b.core.session.input("carry on");
  await takeBack(b);
  const back = await show(parent);
  expect(labelNames(back)).not.toContain("needs-review");
  expect(back.issue.metadata).toMatchObject({ "work.attention": "ok" });
  expect(back.issue.metadata[KEYS.ended]).toBeUndefined();
  expect(back.issue.metadata["work.attention_msg"]).toBeUndefined();
});

test("the review mark leaves a label and an attention someone else set alone at its next prompt", async () => {
  const a = lead(); const parent = await a.plan(["Held alpha"]);
  await kata(["label", "add", parent, "needs-review", "--json"]);
  await a.core.session.shutdown(a.ctx);
  expect((await show(parent)).issue.metadata[KEYS.endedMarks]).toBe("attention");
  const b = await resume(a);
  b.core.session.input("carry on");
  await takeBack(b);
  expect(labelNames(await show(parent))).toContain("needs-review");
});

test("delegates still running at the end do not stop the mark, and the tasks they hold are named", async () => {
  const a = lead(); const parent = await a.plan(["Delegated one", "Delegated two"]);
  await a.delegates.apply(a.started("runner", "Work Delegated one", { ref: await childRef(parent, "Delegated one") } as any));
  await a.core.session.shutdown(a.ctx);
  const ended = await show(parent);
  expect(ended.issue.status).toBe("open");
  expect(labelNames(ended)).toContain("needs-review");
  expect((await commentsOf(parent)).some(c => c.includes("Delegated one") && c.includes("Delegated two"))).toBe(true);
});

test("an older parent a session with no name and no request touches is retitled from its first task", async () => {
  const withTask = lead(); const parent = await earlierParent(withTask);
  expect((await withTask.core.todo.apply(withTask.ctx, "init", { items: ["Dump the tables"] })).failed).toBeFalsy();
  expect(await titleOf(parent)).toBe("Todo plan: Dump the tables");
});

test("taking the marks back leaves an attention message someone else wrote and a review label it did not add", async () => {
  const a = lead(); const parent = await a.plan(["Taken alpha"]);
  await a.core.session.shutdown(a.ctx);
  await kata(["meta", "set", parent, "work.attention_msg", JSON.stringify("Waiting on the release"), "--json-value", "--json"]);
  const b = await resume(a);
  b.core.session.input("go on");
  await takeBack(b);
  const back = await show(parent);
  expect(back.issue.metadata[KEYS.ended]).toBeUndefined();
  expect(back.issue.metadata["work.attention"]).toBe("needs-human");
  expect(back.issue.metadata["work.attention_msg"]).toBe("Waiting on the release");
});

test("a session that is bound again without the person speaking a prompt (a housekeeping end) leaves the marks in place", async () => {
  const a = lead(); const parent = await a.plan(["Housekept alpha"]);
  await a.core.session.shutdown(a.ctx);
  const b = await resume(a);
  await b.core.session.shutdown(b.ctx);
  const view = await show(parent);
  expect(labelNames(view)).toContain("needs-review");
  expect(view.issue.metadata[KEYS.ended]).toBe(a.id);
});

test("a session that goes on after its end audit (a vetoed switch) takes the marks back at its next prompt", async () => {
  const a = lead(); const parent = await a.plan(["Vetoed alpha"]);
  await a.core.session.leave(a.ctx);
  expect(labelNames(await show(parent))).toContain("needs-review");
  a.core.session.input("still here");
  await takeBack(a);
  const view = await show(parent);
  expect(labelNames(view)).not.toContain("needs-review");
  expect(view.issue.metadata[KEYS.ended]).toBeUndefined();
});

test("an empty parent is left open while delegates still run at the end", async () => {
  const a = lead(); await a.view();
  await a.scout("first-scout", "Flat layout.");
  await a.delegates.apply(a.started("still-running", "Keep scanning"));
  const [parent] = await sessionParents("omp", a.id, true);
  await a.core.session.shutdown(a.ctx);
  expect((await show(parent.qualified_id)).issue.status).toBe("open");
});

test("a parent whose session has a name is titled by it, ahead of the first task", async () => {
  fault.sessionName = "Named session";
  const a = lead();
  const parent = await a.plan(["Some task"]);
  expect(await titleOf(parent)).toBe("Named session");
});

test("an end cut off after its record leaves a parent the next prompt cleans, and the record always comes before the visible marks", async () => {
  const a = lead(); const parent = await a.plan(["Cut alpha"]);
  const seen: string[] = [];
  fault.failing = args => {
    if (args[0] === "label" && args[1] === "add") { seen.push("label"); return true; }
    if (args[0] === "meta" && args[1] === "set") seen.push(args[3]);
    return false;
  };
  await a.core.session.shutdown(a.ctx);
  fault.failing = undefined;
  expect(seen.indexOf("omp.ended_by")).toBeGreaterThanOrEqual(0);
  expect(seen.indexOf("omp.ended_by")).toBeLessThan(seen.indexOf("label"));
  expect((await show(parent)).issue.metadata[KEYS.endedMarks]).toBe("label,attention");
  // The label write was cut: now the visible marks land, as a later end would write them, and the next prompt takes them back.
  await kata(["label", "add", parent, "needs-review", "--json"]);
  const b = await resume(a);
  b.core.session.input("go on");
  await takeBack(b);
  const back = await show(parent);
  expect(labelNames(back)).not.toContain("needs-review");
  expect(back.issue.metadata[KEYS.ended]).toBeUndefined();
});

test("a prompt of a session whose parent carries no end marks reads no parent", async () => {
  const a = lead(); await a.plan(["Quiet alpha"]);
  const calls: string[][] = [];
  fault.failing = args => { calls.push(args); return false; };
  a.core.session.input("plain prompt");
  await a.core.session.beforePrompt(a.ctx, {});
  fault.failing = undefined;
  expect(calls.filter(args => args[0] === "show")).toEqual([]);
});
