import { expect, test } from "bun:test";
import { v2Fixture } from "./v2-fixture";

// A new plan task that repeats an open issue outside the plan: omp's todo result names it, in the next result once the mirror has created the task.
const { host, kata, down } = v2Fixture();
const seed = async (title: string) => (await kata(["create", title, "--force-new", "--json"])).issue.short_id as string;
const text = (result: any) => result.content.map((c: any) => c.text).join("\n");
const lines = (...results: any[]) => results.flatMap(r => text(r).split("\n")).filter(l => l.includes("looks like open issue"));

test("omp: a plan task that repeats an open backlog issue is created and a todo result names the issue", async () => {
  const backlog = await seed("Tune the omp cache");
  const app = host(); await app.event("session_start");
  const init = await app.call({ op: "init", items: ["Tune the omp cache"] });
  expect(init.isError, text(init)).toBeUndefined();
  await app.settled();
  const next = await app.call({ op: "append", items: ["Another omp step"] });
  const found = lines(init, next);
  expect(found).toHaveLength(1);
  expect(found[0]).toContain(`looks like open issue v2test#${backlog} ("Tune the omp cache")`);
  const again = await app.call({ op: "append", items: ["A third omp step"] });
  expect(lines(again)).toEqual([]);
});

test("omp: sibling steps that read alike raise no line", async () => {
  const app = host(); await app.event("session_start");
  const init = await app.call({ op: "init", items: ["write omp retry test", "verify omp retry test"] });
  await app.settled();
  const next = await app.call({ op: "append", items: ["Another omp sibling"] });
  expect(lines(init, next)).toEqual([]);
});

test("omp: an issue that carries a plan phase but no plan label is another plan's task and raises no line; an automatic parent made by another host raises none", async () => {
  await kata(["create", "Reindex the omp archive", "--force-new", "--meta", "todo.phase=Old", "--json"]);
  await kata(["create", "Compact the omp shelf", "--force-new", "--meta", "pi.auto_parent=true", "--json"]);
  const app = host(); await app.event("session_start");
  const init = await app.call({ op: "init", items: ["Reindex the omp archive", "Compact the omp shelf"] });
  await app.settled();
  const next = await app.call({ op: "append", items: ["Another omp phase step"] });
  expect(lines(init, next)).toEqual([]);
});

test("omp: a line queued before a /tree move is told once by the next result after it", async () => {
  const backlog = await seed("Tidy the omp tree");
  const app = host(); await app.event("session_start");
  const init = await app.call({ op: "init", items: ["Tidy the omp tree"] });
  await app.settled();
  await app.event("session_tree");
  const next = await app.call({ op: "append", items: ["A step after the tree move"] });
  const found = lines(init, next);
  expect(found).toHaveLength(1);
  expect(found[0]).toContain(`v2test#${backlog}`);
  expect(lines(await app.call({ op: "append", items: ["Another step after the tree move"] }))).toEqual([]);
});

test("omp: a plan made while Kata was down raises its look-alike line when it replays into Kata, and a pass while Kata is down raises none", async () => {
  const backlog = await seed("Repair the omp ledger");
  let unreachable = true;
  const app = host({ before: (args: string[]) => unreachable && (args[0] === "create" || args[0] === "show") ? down() : undefined });
  await app.event("session_start");
  const local = await app.call({ op: "init", items: ["Repair the omp ledger"] });
  expect(lines(local)).toEqual([]);
  expect(lines(await app.call({ op: "append", items: ["A local omp step"] }))).toEqual([]);
  unreachable = false;
  const replayed = await app.call({ op: "append", items: ["A step once Kata is back"] });
  await app.settled();
  const after = await app.call({ op: "append", items: ["The step after that"] });
  const found = lines(replayed, after);
  expect(found).toHaveLength(1);
  expect(found[0]).toContain(`v2test#${backlog}`);
});

test("omp: a line queued before Kata went down is still told by a result while the plan is local", async () => {
  const backlog = await seed("Sweep the omp ledger");
  let unreachable = false;
  const app = host({ before: (args: string[]) => unreachable && (args[0] === "create" || args[0] === "show") ? down() : undefined });
  await app.event("session_start");
  const init = await app.call({ op: "init", items: ["Sweep the omp ledger"] });
  await app.settled();
  unreachable = true;
  const during = await app.call({ op: "append", items: ["A step while Kata is down"] });
  const found = lines(init, during);
  expect(found).toHaveLength(1);
  expect(found[0]).toContain(`v2test#${backlog}`);
});
