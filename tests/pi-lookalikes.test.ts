import { expect, test } from "bun:test";
import { writeFileSync } from "node:fs";
import path from "node:path";
import { piFixture } from "./pi-fixture";

// A new plan task that repeats an open issue outside the plan is created, and the todo result names that issue (a warning, never a block).
const { kata, host, home, show } = piFixture();
const start = async (options: { before?: (args: string[], opts: any) => unknown } = {}) => {
  const app = await host(options);
  await app.event("session_start", { reason: "startup" });
  return app;
};
const seed = async (title: string, ...extra: string[]) => (await kata(["create", title, "--force-new", ...extra, "--json"])).issue.short_id as string;
const text = (result: any) => result.content[0].text as string;
const lines = (result: any) => text(result).split("\n").filter(l => l.includes("looks like open issue"));
const creates = (app: { calls: string[][] }) => app.calls.filter(a => a[0] === "create" && a.includes("--parent"));
const taskOf = async (title: string) => (await kata(["list", "--all", "--status", "all", "--json"])).issues.find((i: any) => i.title === title && i.parent);

test("pi: a plan task that repeats an open backlog issue is created and the result names the issue", async () => {
  const backlog = await seed("Fix login race");
  const app = await start();
  const result = await app.call({ op: "init", items: ["Fix login race"] });
  expect(result.isError, text(result)).toBeUndefined();
  const [line] = lines(result);
  expect(line).toStartWith("Kata: new task pitest#");
  expect(line).toContain(`looks like open issue pitest#${backlog} ("Fix login race")`);
  expect(line).toContain("name that issue as a ticket item");
  expect(await taskOf("Fix login race")).toBeTruthy();
});

test("pi: two outside look-alikes are named in one line", async () => {
  const a = await seed("Rotate signing keys nightly");
  const b = await seed("Rotate signing keys nightly");
  const app = await start();
  const found = lines(await app.call({ op: "init", items: ["Rotate signing keys nightly"] }));
  expect(found).toHaveLength(1);
  expect(found[0]).toContain(`pitest#${a}`);
  expect(found[0]).toContain(`pitest#${b}`);
});

test("pi: sibling steps that read alike, and a title matching the plan's own earlier task, raise no line", async () => {
  const app = await start();
  const first = await app.call({ op: "init", items: ["write retry test", "verify retry test"] });
  expect(first.isError).toBeUndefined();
  expect(lines(first)).toEqual([]);
  expect(await taskOf("write retry test")).toBeTruthy();
  expect(await taskOf("verify retry test")).toBeTruthy();
  const next = await app.call({ op: "append", items: ["verify retry tests"] });
  expect(next.isError).toBeUndefined();
  expect(lines(next)).toEqual([]);
});

test("pi: a title that matches the plan parent raises no line", async () => {
  const app = await start();
  const made = await app.call({ op: "init", message: "Migrate billing exports", items: ["Prepare the schema"] });
  expect(made.isError).toBeUndefined();
  const next = await app.call({ op: "append", items: ["Migrate billing exports"] });
  expect(next.isError).toBeUndefined();
  expect(lines(next)).toEqual([]);
});

test("pi: a title that matches a ticket the plan names as an item raises no line", async () => {
  const ticket = await seed("Harden webhook retries");
  const app = await start();
  const result = await app.call({ op: "init", items: [`pitest#${ticket}: wire it up`, "Harden webhook retries"] });
  expect(result.isError, text(result)).toBeUndefined();
  expect(lines(result)).toEqual([]);
});

test("pi: no look-alike costs one create call and no line", async () => {
  const app = await start();
  const result = await app.call({ op: "init", items: ["Zebra quartz unique one"] });
  expect(lines(result)).toEqual([]);
  expect(creates(app).length).toBe(1);
  expect(creates(app)[0]).not.toContain("--force-new");
});

test("pi: a closed look-alike raises no line", async () => {
  const closed = await seed("Retire the legacy exporter");
  await kata(["close", `pitest#${closed}`, "--wontfix", "--message", "Not needed any more because the team replaced the legacy exporter with a new one", "--json"]);
  const app = await start();
  const result = await app.call({ op: "init", items: ["Retire the legacy exporter"] });
  expect(result.isError, text(result)).toBeUndefined();
  expect(lines(result)).toEqual([]);
});

test("pi: another session's plan task raises no line", async () => {
  const other = await start();
  await other.call({ op: "init", items: ["Reindex the audit table"] });
  const app = await start();
  const result = await app.call({ op: "init", items: ["Reindex the audit table"] });
  expect(result.isError, text(result)).toBeUndefined();
  expect(lines(result)).toEqual([]);
});

test("pi: a look-alike whose read fails raises no line and the task is still created", async () => {
  const backlog = await seed("Compact the event log");
  const app = await start({ before: (args: string[]) => { if (args[0] === "show" && args.includes(`pitest#${backlog}`)) throw new Error("show unavailable"); } });
  const result = await app.call({ op: "init", items: ["Compact the event log"] });
  expect(result.isError, text(result)).toBeUndefined();
  expect(lines(result)).toEqual([]);
  expect(await taskOf("Compact the event log")).toBeTruthy();
});

test("pi: a title with markup and a long text is escaped, collapsed and capped in the line", async () => {
  const long = `Tidy <b>the</b>   cache ${"layer ".repeat(40)}`;
  await seed(long);
  const app = await start();
  const [line] = lines(await app.call({ op: "init", items: [long] }));
  expect(line).toContain("&lt;b&gt;the&lt;/b&gt; cache layer");
  expect(line).not.toContain("<b>");
  expect(line).not.toContain("  ");
  expect(line.length).toBeLessThan(600);
});

test("pi: a replay in another session returns the existing task and raises no line", async () => {
  await seed("Archive stale sessions");
  const ref = `pitest#${await seed("Archive plan parent")}`;
  const lead = await start();
  const first = await lead.call({ op: "init", ref, items: ["Archive stale sessions"] });
  expect(lines(first)).toHaveLength(1);
  const removed = await lead.call({ op: "rm", task: "Archive stale sessions" });
  expect(removed.isError, text(removed)).toBeUndefined();
  const second = await (await start()).call({ op: "init", ref, items: ["Archive stale sessions"] });
  expect(second.isError, text(second)).toBeUndefined();
  expect(text(second)).toContain("Archive stale sessions");
  expect(lines(second)).toEqual([]);
});

test("pi: a failed retry is the create's error and leaves no line", async () => {
  await seed("Split the monolith build");
  const app = await start({ before: (args: string[]) => { if (args[0] === "create" && args.includes("--force-new") && args.includes("--parent")) throw new Error("kata is down"); } });
  const result = await app.call({ op: "init", items: ["Split the monolith build"] });
  expect(result.isError).toBe(true);
  expect(text(result)).not.toContain("looks like open issue");
});

test("pi: the plan parent's own create keeps --force-new", async () => {
  const app = await start();
  await app.call({ op: "init", items: ["Parent flag check item"] });
  const parent = app.calls.filter(a => a[0] === "create" && !a.includes("--parent"));
  expect(parent.length).toBeGreaterThan(0);
  for (const call of parent) expect(call).toContain("--force-new");
});

test("pi: a plan task and an automatic parent take the configured default priority", async () => {
  const config = path.join(home, "config.toml");
  writeFileSync(config, "[create]\ndefault_priority = 2\n");
  try {
    const app = await start();
    const parent = await app.init(["Prioritised pi task"]);
    expect((await show(parent)).issue.priority).toBe(2);
    expect((await show(parent)).children[0].priority).toBe(2);
  } finally { writeFileSync(config, ""); }
});
