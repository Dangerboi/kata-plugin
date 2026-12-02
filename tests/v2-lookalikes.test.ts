import { expect, test } from "bun:test";
import { v2Fixture } from "./v2-fixture";

// A new plan task that repeats an open issue outside the plan: omp's todo result names it, in the next result once the mirror has created the task.
const { host, kata } = v2Fixture();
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
