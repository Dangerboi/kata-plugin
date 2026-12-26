import { expect, test } from "bun:test";
import { writeFileSync } from "node:fs";
import path from "node:path";
import { delegatesFixture } from "./delegates-fixture";
import { EVIDENCE, MESSAGE, planParent } from "../support/kata-fixture";
import { testKataMeets } from "../support/kata-version";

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
  expect(await queue()).not.toContain("Labelled two");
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
const relatedOf = async (ref: string) => JSON.stringify((await show(ref)).links ?? []);
const short = (ref: string) => ref.split("#")[1];
// The duplicate refusal as Kata before 0.28.0 words it: candidates with no status, labels or metadata.
const olderRefusals = () => {
  fault.rewrite = (_args, out) => {
    for (const stream of ["stdout", "stderr"] as const) {
      let body: any;
      try { body = JSON.parse((out[stream] ?? "").trim().split("\n").pop()); } catch { continue; }
      const list = body?.error?.data?.candidates;
      if (!list) continue;
      body.error.data.candidates = list.map(({ uid, short_id, qualified_id, title, score }: any) => ({ uid, short_id, qualified_id, title, score }));
      return { ...out, [stream]: JSON.stringify(body) };
    }
    return out;
  };
};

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

test("a title that matches the plan parent or a ticket the plan names as an item raises no line", async () => {
  const ticket = await seed("Harden webhook retries");
  const a = lead();
  const made = await ok(a, "init", { message: "Migrate billing exports", items: [`${ticket}: wire it up`, "Harden webhook retries"] });
  expect(alike(made)).toEqual([]);
  expect(alike(await ok(a, "append", { items: ["Migrate billing exports"] }))).toEqual([]);
});

test.skipIf(!testKataMeets("0.28.0"))("from Kata's 0.28.0 refusal the new item is linked to the open look-alike and names a closed one of the same title, with no read of either", async () => {
  const open = await seed("Prune orphaned upload chunks"), closed = await seed("Prune orphaned upload chunks");
  await kata(["close", short(closed), "--wontfix", "--message", "Not needed any more because the uploads are pruned by the storage service itself", "--json"]);
  const calls = recordCalls(), a = lead();
  const result = await ok(a, "init", { items: ["Prune orphaned upload chunks"] });
  const [line] = alike(result);
  expect(line).toContain(`open issue ${open}`);
  expect(line).toContain(`closed issue ${closed}`);
  expect(calls.filter(args => args[0] === "show" && (args.includes(open) || args.includes(closed)))).toEqual([]);
  const item = await childOf(planParent(result), "Prune orphaned upload chunks");
  expect(await relatedOf(item.qualified_id)).toContain(short(open));
  expect(await relatedOf(item.qualified_id)).not.toContain(short(closed));
});

test("from an older Kata's refusal the look-alike is read, linked to the new item and named", async () => {
  const open = await seed("Rotate the audit signing certificate");
  olderRefusals();
  const calls = recordCalls();
  const result = await ok(lead(), "init", { items: ["Rotate the audit signing certificate"] });
  expect(alike(result)[0]).toContain(open);
  expect(calls.filter(args => args[0] === "show" && args.includes(open))).toHaveLength(1);
  const item = await childOf(planParent(result), "Rotate the audit signing certificate");
  expect(await relatedOf(item.qualified_id)).toContain(short(open));
});

test("a linked create whose answer is lost is made once, and its replay tells the lead once", async () => {
  const open = await seed("Throttle the webhook fan-out");
  let lost = false;
  fault.rewrite = (args, out) => args[0] === "create" && args.includes("--related") && !lost ? (lost = true, { code: 1, stdout: "", stderr: "the answer was lost", killed: false }) : out;
  const a = lead();
  const result = await ok(a, "init", { items: ["Throttle the webhook fan-out"] });
  expect(lost).toBe(true);
  expect(alike(result)).toHaveLength(1);
  const items = (await children(planParent(result))).filter(c => c.title === "Throttle the webhook fan-out");
  expect(items).toHaveLength(1);
  expect(await relatedOf(items[0]!.qualified_id)).toContain(short(open));
  expect(alike(await ok(a, "view"))).toEqual([]);
});

test("an item a spawn makes is linked to its look-alike, and the lead's next result names it", async () => {
  const open = await seed("Index the archive by tenant");
  const a = lead();
  const parent = await a.plan(["Unrelated first step"]);
  await a.delegates.apply(a.started("scout", "Kata task: Index the archive by tenant\nAdd the index."));
  await a.delegate("scout").assignment();
  const [line] = alike(await ok(a, "view"));
  expect(line).toContain(open);
  expect(await relatedOf((await childOf(parent, "Index the archive by tenant")).qualified_id)).toContain(short(open));
});

test.skipIf(!testKataMeets("0.28.0"))("the parent an init's message titles is linked to its look-alike and says so", async () => {
  const open = await seed("Move the billing cron to the queue");
  const result = await ok(lead(), "init", { message: "Move the billing cron to the queue", items: ["Zinc lantern step"] });
  const [line] = alike(result);
  expect(line).toStartWith("Kata: new plan parent ");
  expect(line).toContain(open);
  expect(await relatedOf(planParent(result))).toContain(short(open));
});

test("an epic's hand-made sub-issues are named once and not loaded, and an item repeating one is told like any look-alike", async () => {
  const epic = await ticketRef("Overhaul the ingest epic");
  const subs: string[] = [];
  for (const title of ["Ingest parser rewrite", "Ingest retry budget", "Ingest dead-letter queue", "Ingest metrics dashboard", "Ingest schema registry"])
    subs.push(`${PROJECT}#${(await kata(["create", title, "--parent", short(epic), "--force-new", "--json"])).issue.short_id}`);
  const a = lead();
  const result = await ok(a, "init", { ref: epic, items: [`${subs[0]}: rewrite it`, "Ingest retry budget"] });
  const [named] = result.text.split("\n").filter(l => l.includes("open sub-issues of"));
  // Four are outside the plan (the ticket item's is in it): three named, one counted.
  expect(named).toContain("and 1 more");
  expect(named).not.toContain(subs[0]);
  expect(alike(result)[0]).toContain(subs[1]);
  const view = (await ok(a, "view")).text;
  expect(view).not.toContain("open sub-issues of");
  expect(view).not.toContain("Ingest dead-letter queue");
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
  olderRefusals();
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

const proof = { message: MESSAGE, evidence: EVIDENCE };
const refused = async (a: Lead, op: string, params: Record<string, unknown>) => {
  const result = await call(a, op, params);
  expect(result.failed, result.text).toBeTruthy();
  return result.text as string;
};
const statusOf = async (ref: string) => (await show(ref)).issue.status as string;

test("part of a title acts on nothing and lists the closest titles; the whole title in another case acts", async () => {
  const a = lead();
  const parent = await a.plan(["Deploy to production today", "Write the release notes"]);
  const deploy = (await childOf(parent, "Deploy to production today")).qualified_id;
  for (const op of ["done", "drop", "rm", "start", "block"]) {
    const text = await refused(a, op, { task: "Deploy to production", ...proof });
    expect(text).toContain(`"Deploy to production today" (${deploy})`);
    expect(text.split("Nothing changed.")[0]).not.toContain("release notes");
  }
  expect((await show(deploy)).issue).toMatchObject({ status: "open", metadata: { "todo.status": "in_progress" } });
  await ok(a, "done", { task: "  deploy TO production   today ", ...proof });
  expect(await statusOf(deploy)).toBe("closed");
});

test("items instead of task is refused, naming the argument, and closes nothing; a done that names nothing closes the task in progress", async () => {
  const a = lead();
  const parent = await a.plan(["Running one", "Waiting one"]);
  const running = (await childOf(parent, "Running one")).qualified_id;
  for (const op of ["done", "drop", "rm", "start", "block"]) expect(await refused(a, op, { items: ["Waiting one"], ...proof })).toContain("`task`");
  expect(await statusOf(running)).toBe("open");
  await ok(a, "done", proof);
  expect(await statusOf(running)).toBe("closed");
});

test("an op that names its task in another argument is refused and leaves the task in progress open", async () => {
  const a = lead();
  const parent = await a.plan(["Running task", "Other task"]);
  const running = (await childOf(parent, "Running task")).qualified_id;
  for (const op of ["done", "drop", "block"]) {
    for (const wrong of [{ content: "Other task" }, { id: "x" }, { ref: running }, { task: "  " }, { items: [] }]) {
      expect(await refused(a, op, { ...wrong, ...proof })).toContain("`task`");
    }
  }
  expect((await show(running)).issue).toMatchObject({ status: "open", metadata: { "todo.status": "in_progress" } });
});

test("/todo block takes a title holding -- whole, and a reason after it", async () => {
  const a = lead();
  const parent = await a.plan(["Active now", "Run tests -- all of them"]);
  const [active, titled] = [(await childOf(parent, "Active now")).qualified_id, (await childOf(parent, "Run tests -- all of them")).qualified_id];
  await a.core.todo.command(a.ctx, "block Run tests -- all of them");
  expect((await show(titled)).issue.metadata["todo.status"]).toBe("blocked");
  expect((await show(active)).issue.metadata["todo.status"]).toBe("in_progress");
  await a.core.todo.command(a.ctx, "unblock Run tests -- all of them");
  await a.core.todo.command(a.ctx, "block Run tests -- all of them -- waiting on CI");
  expect((await show(titled)).issue.metadata).toMatchObject({ "todo.status": "blocked", "work.attention_msg": "waiting on CI" });
});

test("of two tasks of one title with one open, done, drop and block mean the open one and start and rm ask", async () => {
  const a = lead();
  const parent = planParent(await ok(a, "init", { list: [{ phase: "Build", items: ["Check it", "Other"] }, { phase: "Ship", items: ["Check it"] }, { phase: "Release", items: ["Check it"] }] }));
  const copies = (await show(parent)).children.filter((c: { title: string }) => c.title === "Check it") as { qualified_id: string; metadata: Record<string, string> }[];
  const [build, ship, release] = ["Build", "Ship", "Release"].map(phase => copies.find(c => c.metadata["todo.phase"] === phase)!.qualified_id);
  await ok(a, "done", { task: "Check it", phase: "Build", ...proof });
  await ok(a, "done", { task: "Check it", phase: "Ship", ...proof });
  for (const op of ["start", "rm"]) expect(await refused(a, op, { task: "Check it", ...proof })).toContain(build);
  await ok(a, "block", { task: "Check it", reason: "Waiting on a reply" });
  expect((await show(release)).issue.metadata["todo.status"]).toBe("blocked");
  await ok(a, "done", { task: "Check it", ...proof });
  expect([await statusOf(ship), await statusOf(release)]).toEqual(["closed", "closed"]);
});

test("two tasks of one title are refused unqualified and picked by phase or ref, and a phase that does not hold the task is refused", async () => {
  const a = lead();
  const parent = planParent(await ok(a, "init", { list: [{ phase: "Build", items: ["Check it", "Only build"] }, { phase: "Ship", items: ["Check it"] }] }));
  const copies = (await show(parent)).children.filter((c: { title: string }) => c.title === "Check it") as { qualified_id: string; metadata: Record<string, string> }[];
  const [build, ship] = ["Build", "Ship"].map(phase => copies.find(c => c.metadata["todo.phase"] === phase)!.qualified_id);
  const both = await refused(a, "done", { task: "Check it", ...proof });
  expect(both).toContain(build);
  expect(both).toContain(ship);
  expect(await refused(a, "done", { task: "Only build", phase: "Ship", ...proof })).toContain('"Build"');
  await ok(a, "done", { task: "Check it", phase: "Ship", ...proof });
  expect([await statusOf(build), await statusOf(ship)]).toEqual(["open", "closed"]);
  await ok(a, "done", { task: build.split("#")[1], ...proof });
  expect(await statusOf(build)).toBe("closed");
});

test("a ticket item's ref, in each form the plugin prints, names it rather than a title that mentions the ticket", async () => {
  const ticket = await ticketRef("Ticket named by ref");
  const a = lead();
  const parent = await a.plan([`${ticket}: do the work`, `Follow up on ${ticket}`]);
  const follow = (await childOf(parent, `Follow up on ${ticket}`)).qualified_id;
  for (const task of [ticket.split("#")[1], `${ticket} do the work`, `"Follow up on ${ticket}" (${follow})`]) await ok(a, "start", { task });
  await ok(a, "done", { task: ticket, ...proof });
  expect([await statusOf(ticket), await statusOf(follow)]).toEqual(["closed", "open"]);
});

test("a block with only a phase needs one task in progress in it", async () => {
  const a = lead();
  const parent = planParent(await ok(a, "init", { list: [{ phase: "Build", items: ["Built here"] }, { phase: "Ship", items: ["Shipped later"] }] }));
  const built = (await childOf(parent, "Built here")).qualified_id;
  await refused(a, "block", { phase: "Ship", evidence: ["pr:https://github.com/o/r/pull/1"] });
  expect((await show(built)).issue.metadata["work.pr_url"]).toBeUndefined();
  await ok(a, "block", { phase: "Build", reason: "Waiting on a reply" });
  expect((await show(built)).issue.metadata["todo.status"]).toBe("blocked");
});

test("/todo block blocks the task it names, with the reason after --", async () => {
  const a = lead();
  const parent = await a.plan(["Active now", "Named later"]);
  const [active, named] = [(await childOf(parent, "Active now")).qualified_id, (await childOf(parent, "Named later")).qualified_id];
  await a.core.todo.command(a.ctx, "block Named later -- waiting on the vendor");
  expect((await show(named)).issue.metadata).toMatchObject({ "todo.status": "blocked", "work.attention_msg": "waiting on the vendor" });
  expect((await show(active)).issue.metadata["todo.status"]).toBe("in_progress");
  await a.core.todo.command(a.ctx, "block -- waiting too");
  expect((await show(active)).issue.metadata).toMatchObject({ "todo.status": "blocked", "work.attention_msg": "waiting too" });
});

test("a ticket item for a task of the same plan is refused, naming the task", async () => {
  const a = lead();
  const parent = await a.plan(["Already planned"]);
  const child = (await childOf(parent, "Already planned")).qualified_id;
  for (const op of ["append", "init"]) expect(await refused(a, op, { items: ["Already planned", `${child}: the same work`] })).toContain('"Already planned"');
  expect((await a.view()).text).not.toContain("the same work");
  expect(await children(parent)).toHaveLength(1);
});

test("in a saved pair of a task and a ticket item for it, finishing one leaves the blocked other open", async () => {
  // The pair an earlier release let in: the ticket becomes a task of the plan after the item was added.
  const pair = async (name: string) => {
    const ticket = await ticketRef(name);
    const a = lead();
    const parent = await a.plan([`${ticket}: the action`, "Unrelated"]);
    await kata(["edit", ticket, "--parent", parent, "--json"]);
    await kata(["meta", "set", ticket, "todo.phase", "Tasks", "--json"]);
    await a.view();
    return { a, ticket, title: (await show(ticket)).issue.title as string };
  };
  const first = await pair("Pair finished by its task");
  await ok(first.a, "block", { task: `${first.ticket}: the action`, reason: "Waiting on review" });
  await ok(first.a, "done", { task: first.title, ...proof });
  const view = (await first.a.view()).text;
  expect(view).toContain(`[x] ${first.title}`);
  expect(view).toContain(`[!] ${first.ticket}: the action`);

  const second = await pair("Pair finished by its item");
  await ok(second.a, "block", { task: second.ticket, reason: "Waiting on review" });
  await ok(second.a, "done", { task: `${second.ticket}: the action`, ...proof });
  expect((await show(second.ticket)).issue).toMatchObject({ status: "open", metadata: { "todo.status": "blocked" } });
});

test("a phase drop with takeover leaves a task waiting on a PR untouched", async () => {
  const parent = await ticketRef("Shared waiting phase");
  process.env.KATA_REF = parent;
  try {
    const a = lead();
    await a.plan(["Parked step", "Other step"]);
    await ok(a, "start", { task: "Parked step" });
    await ok(a, "block", { task: "Parked step", reason: "In review.", evidence: ["pr:https://github.com/acme/repo/pull/7"] });
    const parked = (await childOf(parent, "Parked step")).short_id;
    const ref = `${parent.split("#")[0]}#${parked}`, before = await show(ref);
    const b = lead();
    await ok(b, "view");
    await ok(b, "drop", { phase: "Tasks", takeover: true, message: "Dropped by the test: the phase is no longer wanted and nothing of it remains." });
    const after = await show(ref);
    expect(after.issue).toEqual(before.issue);
    expect(after.comments ?? []).toEqual(before.comments ?? []);
  } finally { delete process.env.KATA_REF; }
});

test("an init under another parent names the task left waiting on a PR, also one whose title it repeats", async () => {
  const other = await ticketRef("Another parent");
  const a = lead();
  const parent = await a.plan(["Parked twin", "Other step"]);
  await ok(a, "start", { task: "Parked twin" });
  await ok(a, "block", { task: "Parked twin", reason: "In review.", evidence: ["pr:https://github.com/acme/repo/pull/8"] });
  const parked = `${parent.split("#")[0]}#${(await childOf(parent, "Parked twin")).short_id}`;
  const result = await ok(a, "init", { items: ["Parked twin"], ref: other, replace: true });
  expect(result.text).toContain("stay open in Kata");
  expect(result.text).toContain(parked);
});

test("/todo ref on an epic names its hand-made sub-issues with the next plan change", async () => {
  const epic = await ticketRef("Pinned ingest epic");
  const sub = `${PROJECT}#${(await kata(["create", "Pinned parser rewrite", "--parent", short(epic), "--force-new", "--json"])).issue.short_id}`;
  const a = lead();
  await a.core.todo.command(a.ctx, `ref ${epic}`);
  const result = await ok(a, "init", { items: ["A step of its own"] });
  const [named] = result.text.split("\n").filter(l => l.includes("open sub-issues of"));
  expect(named).toContain(sub);
});

// Kata checks only the shape of a checklist written as metadata, so a Kata older than its `checklist` command holds one too.
const setSteps = (ref: string, ...steps: [string, boolean][]) => kata(["meta", "set", ref, "checklist", JSON.stringify(steps.map(([text, done], i) => ({ id: `01ARZ3NDEKTSV4RRFFQ69G5FA${i}`, text, done }))), "--json-value", "--json"]);

test("a ticket item shows its ticket's checklist from the one read of the ticket", async () => {
  const ticket = await ticketRef("Ticket with steps");
  await setSteps(ticket, ["Add a test", false], ["Read the code", true]);
  const a = lead();
  await a.plan([`${ticket}: wire it`, "Beside the ticket"]);
  await ok(a, "start", { task: `${ticket}: wire it` });
  const calls = recordCalls();
  expect((await a.view()).text).toContain(`${ticket}: wire it — steps 1/2\n      - Add a test`);
  expect(calls.filter(args => args.includes(ticket))).toHaveLength(1);
});

test("a done that closes an item with open steps closes it and names them", async () => {
  const a = lead();
  const parent = await a.plan(["Fix the parser", "Write docs"]);
  const parser = (await childOf(parent, "Fix the parser")).qualified_id;
  await setSteps(parser, ["Add a test", false], ["Read the code", true], ["Fix the docs", false]);
  const done = await ok(a, "done", { task: "Fix the parser", message: MESSAGE, evidence: EVIDENCE });
  expect(done.text).toMatch(/Closed Fix the parser \([^)]+\) with 2 open steps: "Add a test", "Fix the docs"\./);
  expect((await show(parser)).issue.status).toBe("closed");
});

test("a ticket item's done names the ticket's open steps only when it closes the ticket", async () => {
  const ticket = await ticketRef("Two items, one ticket");
  await setSteps(ticket, ["Add a test", false]);
  const a = lead();
  await a.plan([`${ticket}: wire it`, `${ticket}: document it`, "Beside the ticket"]);
  const first = await ok(a, "done", { task: `${ticket}: wire it`, message: MESSAGE, evidence: EVIDENCE });
  expect(first.text).not.toContain("open step");
  expect((await show(ticket)).issue.status).toBe("open");
  const last = await ok(a, "done", { task: `${ticket}: document it`, message: MESSAGE, evidence: EVIDENCE });
  expect(last.text).toContain('with 1 open step: "Add a test".');
  expect((await show(ticket)).issue.status).toBe("closed");
});

test("a done of an item whose steps are all done and a drop of one with open steps say nothing about steps", async () => {
  const a = lead();
  const parent = await a.plan(["All ticked", "Given up", "Beside them"]);
  await setSteps((await childOf(parent, "All ticked")).qualified_id, ["Add a test", true]);
  await setSteps((await childOf(parent, "Given up")).qualified_id, ["Add a test", false]);
  const done = await ok(a, "done", { task: "All ticked", message: MESSAGE, evidence: EVIDENCE });
  expect(done.text).not.toContain("open step");
  const dropped = await ok(a, "drop", { task: "Given up", message: "no" });
  expect(dropped.text).not.toContain("open step");
});

test("a plan row copied with its step count names its item, for an op and for init, and a title that ends that way is its own", async () => {
  const a = lead();
  const parent = await a.plan(["Split", "Split — steps 1/2", "Fix the parser"]);
  const parser = await childOf(parent, "Fix the parser");
  await setSteps(parser.qualified_id, ["Add a test", false]);
  const row = `Fix the parser (${PROJECT}#${parser.short_id}) — steps 0/1`;
  expect((await a.view()).text).toContain(row);
  await ok(a, "init", { items: ["Split", "Split — steps 1/2", row] });
  expect((await children(parent)).map(c => c.title).sort()).toEqual(["Fix the parser", "Split", "Split — steps 1/2"]);
  await ok(a, "start", { task: row });
  expect((await show(parser.qualified_id)).issue.metadata["todo.status"]).toBe("in_progress");
  await ok(a, "done", { task: "Split — steps 1/2", message: MESSAGE, evidence: EVIDENCE });
  expect((await show((await childOf(parent, "Split")).qualified_id)).issue.status).toBe("open");
  expect((await show((await childOf(parent, "Split — steps 1/2")).qualified_id)).issue.status).toBe("closed");
});

test("a title that ends like a step count is an item of its own unless it is the row the plan prints, for plain and ticket items", async () => {
  const ticket = await ticketRef("Migration");
  await setSteps(ticket, ["Add a test", false]);
  const a = lead();
  const parent = await a.plan(["Release"]);
  await ok(a, "append", { items: ["Release — steps 2/2", `${ticket}: migrate`, `${ticket}: ship — steps 1/2`, `${ticket}: ship — steps 2/2`] });
  expect((await children(parent)).map(c => c.title).sort()).toEqual(["Release", "Release — steps 2/2"]);
  const rows = (text: string) => text.split("\n").filter(line => line.includes(`${ticket}: `)).map(line => line.slice(line.indexOf(ticket)));
  const listed = [`${ticket}: migrate — steps 0/1`, `${ticket}: ship — steps 1/2 — steps 0/1`, `${ticket}: ship — steps 2/2 — steps 0/1`];
  expect(rows((await a.view()).text)).toEqual(listed);
  await ok(a, "init", { items: ["Release", "Release — steps 2/2", ...listed] });
  expect(rows((await a.view()).text)).toEqual(listed);
  await ok(a, "start", { task: `${ticket}: migrate — steps 1/1` });
  expect((await call(a, "done", { task: "Release — steps 9/9", message: MESSAGE, evidence: EVIDENCE })).failed).toBeTruthy();
  expect((await show((await childOf(parent, "Release")).qualified_id)).issue.status).toBe("open");
});

test("a start of an item whose ticket is no longer read with the plan lists the ticket's steps of now", async () => {
  const ticket = await ticketRef("Ticket taken up again");
  const a = lead();
  await a.plan([`${ticket}: wire it`, "Beside the ticket"]);
  await ok(a, "drop", { task: `${ticket}: wire it`, message: "no" });
  await a.view();
  await setSteps(ticket, ["Add a test", false]);
  const started = await ok(a, "start", { task: `${ticket}: wire it` });
  expect(started.text).toContain(`${ticket}: wire it — steps 0/1\n      - Add a test`);
});

