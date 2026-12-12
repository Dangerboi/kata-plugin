import { expect, test } from "bun:test";
import { piFixture } from "./pi-fixture";

// A new plan task that repeats an open issue outside the plan is created, and the todo result names that issue (a warning, never a block).
const { kata, host } = piFixture();
const start = async (options: { before?: (args: string[], opts: any) => unknown } = {}) => {
  const app = await host(options);
  await app.event("session_start", { reason: "startup" });
  return app;
};
const seed = async (title: string, ...extra: string[]) => (await kata(["create", title, "--force-new", ...extra, "--json"])).issue.short_id as string;
const text = (result: any) => result.content[0].text as string;
const lines = (result: any) => text(result).split("\n").filter(l => l.includes("looks like open issue"));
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

// An init whose second create fails after the first made its task: the look-alike line of the first stays queued for the lead's next result.
async function queuedByFailedInit(title: string, failing: { on: boolean }) {
  const backlog = await seed(title);
  const app = await start({ before: (args: string[]) => { if (failing.on && args[0] === "create" && args.includes("Second item of the failed call")) throw new Error("kata is down"); } });
  const failed = await app.call({ op: "init", items: [title, "Second item of the failed call"] });
  expect(failed.isError).toBe(true);
  expect(lines(failed)).toEqual([]);
  return { app, backlog };
}

test("pi: a line queued before a reload is shown once by the reloaded session", async () => {
  const failing = { on: true };
  const { app, backlog } = await queuedByFailedInit("Vacuum the pi event store", failing);
  await app.event("session_shutdown", { reason: "reload" });
  failing.on = false;
  const again = await host({ sid: app.sid, entries: structuredClone(app.entries) });
  await again.event("session_start", { reason: "reload" });
  const result = await again.call({ op: "append", items: ["Step after the reload"] });
  expect(lines(result)).toHaveLength(1);
  expect(lines(result)[0]).toContain(`pitest#${backlog}`);
  expect(lines(await again.call({ op: "append", items: ["Another step after the reload"] }))).toEqual([]);
});

