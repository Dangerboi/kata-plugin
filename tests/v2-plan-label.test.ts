import { expect, test } from "bun:test";
import { writeFileSync } from "node:fs";
import path from "node:path";
import { eventually } from "./kata-fixture";
import { v2Fixture } from "./v2-fixture";
import { kataViews } from "./omp-host";

// Plan tasks carry the `kata-plan` label, so `kata ready --unowned --no-label kata-plan` leaves them out of the queue.
const { home, run, kata, show, issue, host } = v2Fixture();
const { labelsOf } = kataViews(show);
const PLAN = "kata-plan";
const children = async (parent: string) => (await show(parent)).children as { short_id: string; title: string }[];
const taskRef = async (parent: string, title: string) => `v2test#${(await children(parent)).find(c => c.title === title)!.short_id}`;
const ready = async (...extra: string[]) => (await kata(["ready", "--unowned", ...extra, "--json"])).issues.map((i: any) => i.title) as string[];

test("every plan task carries the plan label and the parent does not", async () => {
  const app = host(); await app.event("session_start");
  const parent = await app.init(["Labelled one", "Labelled two", "Labelled three"]);
  for (const title of ["Labelled one", "Labelled two", "Labelled three"]) expect(await labelsOf(await taskRef(parent, title))).toContain(PLAN);
  expect(await labelsOf(parent)).not.toContain(PLAN);
  expect(await labelsOf(parent)).toContain("omp-session");
});

test("plan task bodies link the parent context", async () => {
  const app = host(); await app.event("session_start");
  const parent = await app.init(["Body-linked task"]);
  const shown = await show(parent);
  expect(shown.children.find((child: any) => child.title === "Body-linked task").body).toBe(`Part of ${parent}: ${shown.issue.title}. Todo task in phase "Tasks".`);
});

test("the ready queue without the plan label lists no plan task and still lists a plain issue", async () => {
  await issue("Queue backlog issue");
  const app = host(); await app.event("session_start");
  await app.init(["Queue first task", "Queue plan task"]);
  const queue = await ready("--no-label", PLAN);
  expect(queue.some(title => title.startsWith("Queue backlog issue"))).toBe(true);
  expect(queue).not.toContain("Queue plan task");
  expect(await ready()).toContain("Queue plan task");
});

test("a task naming a ticket gets no plan label", async () => {
  const ticket = await issue("Named ticket");
  const app = host(); await app.event("session_start");
  await app.init([`v2test#${ticket}: do the named work`, "Plain beside ticket"]);
  expect(await labelsOf(`v2test#${ticket}`)).not.toContain(PLAN);
});

// Runs the plugin's first create that `matches` as an earlier version did, without the plan label.
function withoutLabel(matches: (args: string[]) => boolean) {
  const made: { short_id?: string } = {};
  const before = async (args: string[], opts: { cwd: string }) => {
    if (made.short_id || args[0] !== "create" || !matches(args)) return;
    const kept: string[] = [];
    for (let i = 0; i < args.length; i++) { if (args[i] === "--label" && args[i + 1] === PLAN) i++; else kept.push(args[i]); }
    const out = await run(kept, opts.cwd);
    if (out.code) throw new Error(out.stderr);
    made.short_id = JSON.parse(out.stdout).issue.short_id;
  };
  return { made, before };
}

// Drops `title`, leaves it out of the plan, then appends it again: the plugin creates it under the same key and Kata's replay answer names the closed task.
async function replay(app: ReturnType<typeof host>, title: string, sibling: string) {
  expect((await app.call({ op: "drop", task: title })).isError).toBeUndefined();
  expect((await app.call({ op: "init", items: [sibling] })).isError).toBeUndefined();
  const again = await app.call({ op: "append", items: [title] });
  expect(again.isError, again.content?.[0]?.text).toBeUndefined();
}
const planAdds = (app: ReturnType<typeof host>, ref: string) => app.calls.filter(args => args[0] === "label" && args[1] === "add" && args[2] === ref && args.includes(PLAN)).length;

test("an earlier version's task is adopted and gets the label once", async () => {
  const earlier = withoutLabel(args => args.includes("Legacy labelled"));
  const app = host({ before: earlier.before }); await app.event("session_start");
  const parent = await app.init(["Legacy labelled", "Legacy sibling"]);
  const ref = `v2test#${earlier.made.short_id}`;
  expect(await labelsOf(ref)).toContain(PLAN);
  expect(planAdds(app, ref)).toBe(1);
  await replay(app, "Legacy labelled", "Legacy sibling");
  expect(planAdds(app, ref)).toBe(1);
  expect((await children(parent)).filter(c => c.title === "Legacy labelled")).toHaveLength(1);
});

test("a task replayed after a drop keeps its label and is not labelled again", async () => {
  const app = host(); await app.event("session_start");
  const parent = await app.init(["Replayed label task", "Replay sibling"]);
  const ref = await taskRef(parent, "Replayed label task");
  await replay(app, "Replayed label task", "Replay sibling");
  expect((await show(ref)).issue.status).toBe("open");
  expect(await labelsOf(ref)).toContain(PLAN);
  expect(planAdds(app, ref)).toBe(0);
});

test("a task an earlier version made, closed and replayed has the label afterwards", async () => {
  const earlier = withoutLabel(args => args.includes("Legacy reopened"));
  const app = host({ before: earlier.before }); await app.event("session_start");
  await app.init(["Legacy reopened", "Reopen sibling"]);
  const ref = `v2test#${earlier.made.short_id}`;
  await replay(app, "Legacy reopened", "Reopen sibling");
  expect((await show(ref)).issue.status).toBe("open");
  expect(await labelsOf(ref)).toContain(PLAN);
});

test("a failed label add leaves the adopted task in the plan and the next adoption retries", async () => {
  const earlier = withoutLabel(args => args.includes("Unlabelled outage"));
  let failing = true;
  const before = async (args: string[], opts: { cwd: string }) => {
    if (failing && args[0] === "label" && args[1] === "add" && args.includes(PLAN)) return { code: 1, stdout: "", stderr: "boom" };
    return earlier.before(args, opts);
  };
  const app = host({ before }); await app.event("session_start");
  const parent = await app.init(["Unlabelled outage", "Outage sibling"]);
  const ref = `v2test#${earlier.made.short_id}`;
  expect((await children(parent)).map(c => c.title)).toContain("Unlabelled outage");
  expect(await labelsOf(ref)).not.toContain(PLAN);
  failing = false;
  await replay(app, "Unlabelled outage", "Outage sibling");
  expect(await labelsOf(ref)).toContain(PLAN);
});

test("a task flagged for review keeps the plan label beside the review label", async () => {
  const app = host(); await app.event("session_start");
  const parent = await app.init(["Reviewed label task"]);
  const ref = await taskRef(parent, "Reviewed label task");
  const list = app.list();
  list[0]!.tasks[0]!.status = "completed";
  await app.edit(list);
  await eventually(async () => (await labelsOf(ref)).includes("needs-review"), true);
  expect(await labelsOf(ref)).toEqual(expect.arrayContaining([PLAN, "needs-review"]));
});
