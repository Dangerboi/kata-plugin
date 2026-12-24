import { expect, test } from "bun:test";
import { piFixture } from "./pi-fixture";

// Closes driven through pi's todo tool: a ticket-only plan, an explicit parent whose close Kata rejects, and wontfix floors.
const { issue, show, host, kata, unique, evidence, message } = piFixture();

test("a plan of only ticket items reports an id-shaped task that names no issue as a Kata error, as a plan with a parent does", async () => {
  const app = await host(); await app.event("session_start", { reason: "startup" });
  const a = await issue(`Ticket A ${unique()}`);
  await app.call({ op: "init", items: [`pitest#${a}: only step`] });
  const result = await app.call({ op: "done", task: "0123456789abcdefghjkmnpqrs", message, evidence });
  expect(result.isError).toBe(true);
  expect(result.content[0].text).toContain("issue not found");
});

test("an explicit parent is never auto-closed and a close Kata rejects leaves the task active", async () => {
  const ref = await issue(`Explicit parent ${unique()}`); process.env.KATA_REF = ref;
  let deny = true;
  const app = await host({ before: (a: string[]) => a[0] === "close" && deny ? { code: 1, stderr: "evidence denied", stdout: "" } : undefined });
  await app.event("session_start", { reason: "startup" }); await app.init(["A guarded task"]);
  expect((await app.call({ op: "done", message, evidence })).isError).toBe(true);
  expect((await show(ref)).children[0].metadata["todo.status"]).toBe("in_progress");
  deny = false; expect((await app.call({ op: "done", message, evidence })).isError).toBeUndefined();
  expect((await show(ref)).issue.status).toBe("open");
});

test("a drop closes wontfix and the /todo done command closes done, each through real Kata guards", async () => {
  const app = await host(); await app.event("session_start", { reason: "startup" });
  const ref = await app.init(["x", "y", "z"]);
  expect((await app.call({ op: "drop", task: "x", message: "no" })).isError).toBeUndefined();
  await app.command("start y");
  await app.command("done");
  await app.command("done");
  const reasons = Object.fromEntries((await show(ref)).children.map((c: any) => [c.title, c.closed_reason]));
  expect(reasons).toEqual({ x: "wontfix", y: "done", z: "done" });
});

test("a removed task a person reopened is listed again, open when it was, done when it was or replaced by a new plan, and counts at its next close", async () => {
  const app = await host(); await app.event("session_start", { reason: "startup" });
  const parent = await app.init(["Keep", "Cut open", "Cut done", "Replaced"]);
  const ok = async (params: Record<string, unknown>) => { const result = await app.call(params); expect(result.isError, result.content[0].text).toBeUndefined(); return result.content[0].text as string; };
  await ok({ op: "done", task: "Cut done", message, evidence });
  await ok({ op: "rm", task: "Cut open" });
  await ok({ op: "rm", task: "Cut done" });
  await ok({ op: "init", replace: true, items: ["Keep"] });
  const names = ["Cut open", "Cut done", "Replaced"];
  const rows = async () => (await show(parent)).children.filter((c: any) => names.includes(c.title));
  for (const child of await rows()) {
    expect(child.metadata["todo.removed"]).toBe(true);
    await kata(["reopen", `pitest#${child.short_id}`, "--json"]);
  }
  const listed = await ok({ op: "view" });
  for (const name of names) expect(listed).toContain(name);
  for (const child of await rows()) expect(child.metadata["todo.removed"]).toBeUndefined();
  await ok({ op: "drop", task: "Cut open", message: "Not wanted after all, so it is dropped again by this test." });
  await ok({ op: "done", task: "Cut done", message: `${message} Finished a second time after the reopen.`, evidence });
  const after = await ok({ op: "view" });
  for (const name of names) expect(after).toContain(name);
});
