import { expect, test } from "bun:test";
import { writeFileSync } from "node:fs";
import path from "node:path";
import { NO_JOB } from "../../core/kata-cli";
import { delegatesFixture } from "./delegates-fixture";
import { EVIDENCE, MESSAGE, planParent } from "../support/kata-fixture";

// What the core decides about a plan as the lead's `todo` tool writes it into Kata: labels, priority, phase links, look-alike lines, close wording, bodies and cited tickets.
// The hosts only pass these through; each keeps one test that its adapter does.
const { lead, show, kata, home, issue, ticketRef, labels, closesOf, PROJECT } = delegatesFixture();

type Lead = ReturnType<typeof lead>;
const call = (a: Lead, op: string, params: Record<string, unknown> = {}) => a.core.todo.apply(a.ctx, op, params, NO_JOB);
const ok = async (a: Lead, op: string, params: Record<string, unknown> = {}) => {
  const result = await call(a, op, params);
  expect(result.failed, result.text).toBeFalsy();
  return result;
};
const children = async (parent: string) => (await show(parent)).children as { short_id: string; title: string; qualified_id: string; body?: string; blocked_by?: { qualified_id: string }[] }[];
const childOf = async (parent: string, title: string) => (await children(parent)).find(c => c.title === title)!;
const PLAN = "kata-plan";

const withConfig = async (text: string, fn: () => Promise<void>) => {
  const config = path.join(home, "config.toml");
  writeFileSync(config, text);
  try { await fn(); } finally { writeFileSync(config, ""); }
};

test("every plan task carries the plan label, a task naming a ticket and the parent do not, and the ready queue without the label lists no plan task", async () => {
  const ticket = await ticketRef("Named ticket");
  await issue("Backlog beside the plan");
  const a = lead();
  const parent = await a.plan(["Labelled one", "Labelled two", `${ticket}: do the named work`]);
  for (const title of ["Labelled one", "Labelled two"]) expect(labels(await show((await childOf(parent, title)).qualified_id))).toContain(PLAN);
  expect(labels(await show(parent))).not.toContain(PLAN);
  expect(labels(await show(ticket))).not.toContain(PLAN);
  const queue = async (...extra: string[]) => (await kata(["ready", "--unowned", ...extra, "--json"])).issues.map((i: { title: string }) => i.title) as string[];
  const withoutPlan = await queue("--no-label", PLAN);
  expect(withoutPlan.some(title => title.startsWith("Backlog beside the plan"))).toBe(true);
  expect(withoutPlan).not.toContain("Labelled two");
  expect(await queue()).toContain("Labelled two");
});

test("plan tasks and the automatic parent take the [create] default priority; without one they take Kata's own", async () => {
  const plain = async (title: string) => (await show(await ticketRef(title))).issue.priority;
  await withConfig("[create]\ndefault_priority = 2\n", async () => {
    const a = lead();
    const parent = await a.plan(["Fresh priority child"]);
    expect((await show(parent)).issue.priority).toBe(2);
    expect((await show((await childOf(parent, "Fresh priority child")).qualified_id)).issue.priority).toBe(2);
  });
  const b = lead();
  const parent = await b.plan(["Unconfigured child"]);
  expect((await show((await childOf(parent, "Unconfigured child")).qualified_id)).issue.priority).toBe(await plain("Unconfigured plain"));
});

test("a [create] section Kata rejects is shown with Kata's message, and the same call works once the section is fixed", async () => {
  const cases: [string, RegExp][] = [
    ["[create]\ndefault_priority = 9\n", /default_priority must be an integer between 0 and 4/],
    ["[create]\ndefault_priorty = 2\n", /unknown create key/],
  ];
  for (const [text, message] of cases) {
    const a = lead();
    await withConfig(text, async () => {
      const refused = await call(a, "init", { items: ["Rejected config"] });
      expect(refused.failed).toBeTruthy();
      expect(refused.text).toMatch(message);
    });
    await ok(a, "init", { items: ["Rejected config"] });
  }
});

test("a later phase's tasks are blocked by the whole phase before it in Kata, and only the first phase is ready", async () => {
  const a = lead();
  const parent = planParent(await ok(a, "init", { list: [{ phase: "Design", items: ["Link design one", "Link design two"] }, { phase: "Build", items: ["Link build"] }] }));
  const kids = await children(parent);
  const design = kids.filter(c => c.title.startsWith("Link design")).map(c => c.qualified_id).sort();
  expect((await childOf(parent, "Link build")).blocked_by!.map(b => b.qualified_id).sort()).toEqual(design);
  for (const title of ["Link design one", "Link design two"]) expect((await childOf(parent, title)).blocked_by ?? []).toEqual([]);
  const ready = (await kata(["ready", "--json"])).issues.map((i: { title: string }) => i.title);
  expect(ready).toEqual(expect.arrayContaining(["Link design one"]));
  expect(ready).not.toContain("Link build");
});

test("a new task that repeats an open backlog issue is created and the result names the issue once; sibling steps, another plan's task and another host's automatic parent raise no line", async () => {
  const backlog = await ticketRef("Tune the core cache");
  await kata(["create", "Reindex the core archive", "--force-new", "--meta", "todo.phase=Old", "--json"]);
  await kata(["create", "Compact the core shelf", "--force-new", "--meta", "pi.auto_parent=true", "--json"]);
  const alike = (result: { text: string }) => result.text.split("\n").filter(line => line.includes("looks like open issue"));
  const a = lead();
  const init = await ok(a, "init", { items: ["Tune the core cache", "write core retry test", "verify core retry test", "Reindex the core archive", "Compact the core shelf"] });
  const next = await ok(a, "append", { items: ["Another core step"] });
  const found = [...alike(init), ...alike(next)];
  expect(found).toHaveLength(1);
  expect(found[0]).toContain(`${backlog} ("Tune the core cache")`);
  expect(alike(await ok(a, "append", { items: ["A third core step"] }))).toEqual([]);
});

test("a short message keeps the agent's words and gains the evidence and the task title; a long one goes as written; several evidence entries are listed in order, whitespace collapsed", async () => {
  const a = lead();
  const parent = await a.plan(["Update README link", "Long message", "Many proofs"]);
  const sent = async (title: string) => (await closesOf((await childOf(parent, title)).short_id))[0].payload.message as string;
  await ok(a, "done", { task: "Update README link", message: "Fixed link", evidence: ["test:bun test"] });
  const link = await childOf(parent, "Update README link");
  expect(await sent("Update README link")).toBe(`Fixed link; verified by test:bun test (task: Update README link; ${link.qualified_id})`);
  await ok(a, "done", { task: "Long message", message: MESSAGE, evidence: EVIDENCE });
  expect(await sent("Long message")).toStartWith(`${MESSAGE} (task: Long message;`);
  await ok(a, "done", { task: "Many proofs", message: "Done", evidence: ["commit:abc1234", "test:bun\ttest\nall"] });
  expect(await sent("Many proofs")).toStartWith("Done; verified by commit:abc1234, test:bun test all (task: Many proofs;");
});

test("a done without evidence is refused whatever the message, and nothing closes", async () => {
  const a = lead();
  const parent = await a.plan(["x"]);
  for (const params of [{ message: "ok", evidence: [] }, { message: MESSAGE, evidence: [] }, {}]) {
    const refused = await call(a, "done", { task: "x", ...params });
    expect(refused.failed).toBeTruthy();
    expect(refused.text).toContain("evidence");
  }
  expect(await closesOf((await childOf(parent, "x")).short_id)).toHaveLength(0);
  expect((await show((await childOf(parent, "x")).qualified_id)).issue.status).toBe("open");
});

test("a drop with a short reason closes as wontfix with the reason as given", async () => {
  const a = lead();
  const parent = await a.plan(["Maybe later"]);
  await ok(a, "drop", { task: "Maybe later", message: "no" });
  const closed = await closesOf((await childOf(parent, "Maybe later")).short_id);
  expect(closed[0].payload.message).toContain("Reason: no.");
});

test("body lands on the automatic parent at init and on one appended task, and is refused where it has no issue to land on", async () => {
  const a = lead();
  const parent = planParent(await ok(a, "init", { items: ["Body first"], body: "Why this plan exists." }));
  expect((await show(parent)).issue.body).toBe("Why this plan exists.");
  expect((await childOf(parent, "Body first")).body ?? "").toBe("");
  await ok(a, "append", { items: ["Body second"], body: "What this task is for." });
  await ok(a, "append", { items: ["Body third"] });
  expect((await childOf(parent, "Body second")).body).toBe("What this task is for.");
  expect((await childOf(parent, "Body third")).body ?? "").toBe("");
  const refusals: [Record<string, unknown>, string][] = [
    [{ items: ["Body fourth", "Body fifth"], body: "One body" }, "several items"],
    [{ items: [`${parent}: Body ticket`], body: "No" }, "ticket item"],
  ];
  for (const [params, phrase] of refusals) {
    const refused = await call(a, "append", params);
    expect(refused.failed).toBeTruthy();
    expect(refused.text).toContain(phrase);
  }
  for (const [params, phrase] of [[{ items: ["Body replacement"], replace: true, body: "No" }, "creates none"], [{ items: ["Body sixth"], ref: parent, body: "No" }, "init with ref"]] as const) {
    const refused = await call(a, "init", params);
    expect(refused.failed).toBeTruthy();
    expect(refused.text).toContain(phrase);
  }
  expect((await children(parent)).map(c => c.title)).not.toContain("Body fourth");
  expect((await children(parent)).map(c => c.title)).toContain("Body first");
});

test("an appended item citing a ticket gets its own issue, a related link and one lead line; ticket items, the plan's parent and unknown projects give none", async () => {
  const a = lead();
  const parent = await a.plan(["Cite base"]);
  const cited = await ticketRef("Cited ticket");
  const result = await ok(a, "append", { items: [`Review the gaps (${cited})`] });
  expect(result.text).toContain(`cites ${cited}`);
  expect(JSON.stringify((await show((await childOf(parent, `Review the gaps (${cited})`)).qualified_id)).links ?? [])).toContain(cited.split("#")[1]);
  const github = `Read the GitHub thread ${PROJECT}#2041`;
  for (const entry of [`${cited}: review`, `Review the parent (${parent})`, "Mention nope#abcd", github]) expect((await ok(a, "append", { items: [entry] })).text).not.toContain(" cites ");
  expect((await children(parent)).some(c => c.title === github)).toBe(true);
  const later = await ticketRef("Later cited ticket");
  expect((await ok(a, "append", { items: [`Port ${PROJECT}#2041 and ${cited} into ${later}`] })).text).toContain(`cites ${later}`);
});

test("items that cite tickets in one call are told in one line; a ticket the same call plans as an item is no cite, in either order", async () => {
  const a = lead();
  await a.plan(["Cite batch base"]);
  const [t1, t2, t3, t4] = [await ticketRef("First cited"), await ticketRef("Second cited"), await ticketRef("Planned in the same call"), await ticketRef("Planned after its cite")];
  const lines = (await ok(a, "append", { items: [`Check ${t1}`, `Check ${t2}`] })).text.split("\n").filter(line => line.includes(" cites "));
  expect(lines).toHaveLength(1);
  expect(lines[0]).toContain(t1);
  expect(lines[0]).toContain(t2);
  expect((await ok(a, "append", { items: [`${t3}: fix the parser`, `Write tests for ${t3}`] })).text).not.toContain(" cites ");
  expect((await ok(a, "append", { items: [`Write tests for ${t4}`, `${t4}: fix the lexer`] })).text).not.toContain(" cites ");
});
