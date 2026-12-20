import { expect, test } from "bun:test";
import { delegatesFixture } from "./delegates-fixture";
import { createLedger } from "../../core/session-ledger";
import { sessionParentKeys } from "../../core/model";
import { labelNames } from "../support/kata-fixture";

// The automatic parent a session makes: the label every host's parent shares, its title, and what the session's end leaves of it.
const KEYS = sessionParentKeys("omp");
const COMMON = "kata-session-parent";
const { kata, show, commentsOf, sessionParents, closesOf, deleteIssue, childRef, lead, resume, cwd } = delegatesFixture();
type Lead = ReturnType<typeof lead>;
const titleOf = async (parent: string) => (await show(parent)).issue.title as string;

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
  expect(view.issue.title).toBe("Migrate the billing exports");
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

test("a session that ends with tasks open marks the parent for review, once, and the same session binding it again takes the marks back", async () => {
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
  expect((await b.core.todo.apply(b.ctx, "view", {}, { force: true })).failed).toBeFalsy();
  const back = await show(parent);
  expect(labelNames(back)).not.toContain("needs-review");
  expect(back.issue.metadata).toMatchObject({ "work.attention": "ok" });
  expect(back.issue.metadata[KEYS.ended]).toBeUndefined();
  expect(back.issue.metadata["work.attention_msg"]).toBeUndefined();
});

test("the review mark leaves a label and an attention someone else set alone when the session binds the parent again", async () => {
  const a = lead(); const parent = await a.plan(["Held alpha"]);
  await kata(["label", "add", parent, "needs-review", "--json"]);
  await a.core.session.shutdown(a.ctx);
  expect((await show(parent)).issue.metadata[KEYS.endedMarks]).toBe("attention");
  const b = await resume(a);
  await b.core.todo.apply(b.ctx, "view", {}, { force: true });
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
