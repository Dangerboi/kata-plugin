import { expect, test } from "bun:test";
import { writeFileSync } from "node:fs";
import path from "node:path";
import { delegatesFixture } from "./delegates-fixture";
import { EVIDENCE, MESSAGE, planParent } from "../support/kata-fixture";

// What the core decides about a plan as the lead's `todo` tool writes it into Kata: labels, priority, phase links, look-alike lines, close wording, bodies and cited tickets.
// The hosts only pass these through; each keeps one test that its adapter does.
const { lead, show, kata, home, issue, ticketRef, labels, closesOf, fault, PROJECT } = delegatesFixture();

type Lead = ReturnType<typeof lead>;
const call = (a: Lead, op: string, params: Record<string, unknown> = {}) => a.core.todo.apply(a.ctx, op, params);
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
  const a = lead();
  const init = await ok(a, "init", { items: ["Tune the core cache", "write core retry test", "verify core retry test", "Reindex the core archive", "Compact the core shelf"] });
  const next = await ok(a, "append", { items: ["Another core step"] });
  const found = [...alike(init), ...alike(next)];
  expect(found).toHaveLength(1);
  expect(found[0]).toContain(`${backlog} ("Tune the core cache")`);
  expect(alike(await ok(a, "append", { items: ["A third core step"] }))).toEqual([]);
});

const alike = (result: { text: string }) => result.text.split("\n").filter(line => line.includes("looks like open issue"));
const seed = async (title: string) => `${PROJECT}#${(await kata(["create", title, "--force-new", "--json"])).issue.short_id}`;
const recordCalls = () => { const calls: string[][] = []; fault.holding = async args => { calls.push(args); }; return calls; };

test("a look-alike line names the new task, the open issue and the ticket-item way out; two outside look-alikes share one line", async () => {
  const backlog = await seed("Fix login race"), first = await seed("Rotate signing keys nightly"), second = await seed("Rotate signing keys nightly");
  const a = lead();
  const [line] = alike(await ok(a, "init", { items: ["Fix login race"] }));
  expect(line).toStartWith(`Kata: new task ${PROJECT}#`);
  expect(line).toContain(`looks like open issue ${backlog} ("Fix login race")`);
  expect(line).toContain("name that issue as a ticket item");
  const both = alike(await ok(a, "append", { items: ["Rotate signing keys nightly"] }));
  expect(both).toHaveLength(1);
  expect(both[0]).toContain(first);
  expect(both[0]).toContain(second);
});

test("a title that matches the plan parent, a ticket the plan names as an item, or a closed issue raises no line", async () => {
  const ticket = await seed("Harden webhook retries"), closed = await seed("Retire the legacy exporter");
  await kata(["close", closed.split("#")[1], "--wontfix", "--message", "Not needed any more because the team replaced the legacy exporter with a new one", "--json"]);
  const a = lead();
  const made = await ok(a, "init", { message: "Migrate billing exports", items: [`${ticket}: wire it up`, "Harden webhook retries", "Retire the legacy exporter"] });
  expect(alike(made)).toEqual([]);
  expect(alike(await ok(a, "append", { items: ["Migrate billing exports"] }))).toEqual([]);
});

test("another session's plan task raises no line, and a replay of a plan in another session returns the existing task with no line", async () => {
  const other = lead();
  await ok(other, "init", { items: ["Reindex the audit table"] });
  expect(alike(await ok(lead(), "init", { items: ["Reindex the audit table"] }))).toEqual([]);
  await seed("Archive stale sessions");
  const ref = await ticketRef("Archive plan parent");
  const first = lead();
  expect(alike(await ok(first, "init", { ref, items: ["Archive stale sessions"] }))).toHaveLength(1);
  await ok(first, "rm", { task: "Archive stale sessions" });
  const second = await ok(lead(), "init", { ref, items: ["Archive stale sessions"] });
  expect(second.text).toContain("Archive stale sessions");
  expect(alike(second)).toEqual([]);
});

test("a plan task with no look-alike costs one create call without --force-new, and the plan parent's own create keeps it", async () => {
  const calls = recordCalls();
  await ok(lead(), "init", { items: ["Zebra quartz unique one"] });
  const creates = calls.filter(args => args[0] === "create");
  const tasks = creates.filter(args => args.includes("--parent")), parents = creates.filter(args => !args.includes("--parent"));
  expect(tasks).toHaveLength(1);
  expect(tasks[0]).not.toContain("--force-new");
  expect(parents.length).toBeGreaterThan(0);
  for (const parent of parents) expect(parent).toContain("--force-new");
});

test("a look-alike whose read fails raises no line and the task is still created; a retry that fails is the create's error with no line", async () => {
  const backlog = await seed("Compact the event log");
  fault.failing = args => args[0] === "show" && args.includes(backlog);
  const a = lead();
  const result = await ok(a, "init", { items: ["Compact the event log"] });
  expect(alike(result)).toEqual([]);
  fault.failing = undefined;
  expect((await childOf(planParent(result), "Compact the event log"))).toBeTruthy();
  await seed("Split the monolith build");
  fault.failing = args => args[0] === "create" && args.includes("--force-new") && args.includes("--parent");
  const failed = await call(lead(), "init", { items: ["Split the monolith build"] });
  expect(failed.failed).toBeTruthy();
  expect(failed.text).not.toContain("looks like open issue");
});

test("a look-alike title with markup and a long text is escaped, collapsed and capped in the line", async () => {
  const long = `Tidy <b>the</b>   cache ${"layer ".repeat(40)}`;
  await seed(long);
  const [line] = alike(await ok(lead(), "init", { items: [long] }));
  expect(line).toContain("&lt;b&gt;the&lt;/b&gt; cache layer");
  expect(line).not.toContain("<b>");
  expect(line).not.toContain("  ");
  expect(line.length).toBeLessThan(600);
});

test("a line queued before a call failed is shown once by a view, and neither the next result nor a replay of the failed call shows it again", async () => {
  const backlog = await seed("Rebuild the search index");
  fault.failing = args => args[0] === "create" && args.includes("Second item of the failed call");
  const a = lead();
  const failed = await call(a, "init", { items: ["Rebuild the search index", "Second item of the failed call"] });
  expect(failed.failed).toBeTruthy();
  expect(alike(failed)).toEqual([]);
  const viewed = alike(await call(a, "view"));
  expect(viewed).toHaveLength(1);
  expect(viewed[0]).toContain(backlog);
  expect(alike(await call(a, "view"))).toEqual([]);
  fault.failing = undefined;
  expect(alike(await ok(a, "init", { items: ["Rebuild the search index", "Second item of the failed call"] }))).toEqual([]);
  expect(alike(await ok(a, "append", { items: ["A later step"] }))).toEqual([]);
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
