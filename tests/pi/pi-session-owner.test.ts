import { expect, test } from "bun:test";
import { eventually, later } from "../support/kata-fixture";
import { siblingThrottle } from "../support/kata-errors";
import { piFixture } from "./pi-fixture";

// Ownership of a plan task between two pi leads of one actor, through pi's own todo tool and /todo command: refusals for another
// session's task, takeover, init replace and a close Kata deferred.
const { show, host, evidence, message, unique } = piFixture();

const held = (parent: string, title: string) => show(parent).then(shown => shown.children.find((c: { title: string }) => c.title === title));
// A /todo that changes the plan answers with a message; a refusal answers the person through notify.
const told = (lead: { notices: any[] }) => String(lead.notices.at(-1)[0]);
const start = async () => { const lead = await host(); await lead.event("session_start", { reason: "startup" }); return lead; };
async function twoLeads(title: string, ...others: string[]) {
  const a = await start();
  const parent = await a.init([title, ...others]);
  await a.call({ op: "start", task: title });
  process.env.KATA_REF = parent;
  const b = await start();
  return { a, b, parent, ref: (await held(parent, title)).qualified_id as string };
}

test("start, done, drop and block of a task another pi lead started are refused", async () => {
  const { a, b, ref } = await twoLeads("Held pi task");
  for (const params of [{ op: "start", task: "Held pi task" }, { op: "done", task: "Held pi task", message, evidence }, { op: "drop", task: "Held pi task", message: "not needed" }, { op: "block", task: "Held pi task", reason: "waiting" }]) {
    const result = await b.call(params);
    expect(result.isError).toBe(true);
    expect(result.content[0].text).toContain(`started by another session (${a.sid})`);
  }
  const after = await show(ref);
  expect(after.issue.status).toBe("open");
  expect(after.issue.metadata["todo.status"]).toBe("in_progress");
  expect(after.issue.metadata["todo.session"]).toBe(a.sid);
  expect((await a.call({ op: "done", task: "Held pi task", message, evidence })).isError).toBeUndefined();
  expect((await show(ref)).issue.status).toBe("closed");
});

test("a /todo command is refused on another pi lead's task; /todo takeover takes it over", async () => {
  const { a, b, ref } = await twoLeads("Commanded pi task");
  await b.command("done Commanded pi task");
  expect(told(b)).toContain(`started by another session (${a.sid})`);
  expect((await show(ref)).issue.status).toBe("open");
  await b.command("takeover Commanded pi task");
  const taken = await show(ref);
  expect(taken.issue.metadata["todo.session"]).toBe(b.sid);
  expect(taken.comments.some((c: { body: string }) => c.body.startsWith(`Taken over by session ${b.sid}`))).toBe(true);
  await b.command("done Commanded pi task");
  expect((await show(ref)).issue.status).toBe("closed");
});

test("init replace cannot drop a task another pi lead started, and the refusal names the takeover in pi's words", async () => {
  const { b, parent, ref } = await twoLeads("Kept pi task");
  const result = await b.call({ op: "init", replace: true, items: ["A different plan"] });
  expect(result.isError).toBe(true);
  expect(result.content[0].text).toContain("another session started");
  expect(result.content[0].text).toContain("takeover: true");
  expect((await show(parent)).children.map((c: { title: string }) => c.title)).not.toContain("A different plan");
  expect((await show(ref)).issue.status).toBe("open");
});

test("a lead's end keeps the hold of a task whose close Kata deferred, and the resumed session makes that close", async () => {
  let throttled = true;
  const sid = `pi-deferred-${unique()}`;
  const a = await host({ sid, before: (args: string[]) => args[0] === "close" && throttled ? siblingThrottle() : undefined });
  await a.event("session_start", { reason: "startup" });
  const parent = await a.init(["Deferred pi close"]);
  await a.call({ op: "start", task: "Deferred pi close" });
  const ref = (await held(parent, "Deferred pi close")).qualified_id as string;
  expect((await a.call({ op: "done", task: "Deferred pi close", message, evidence })).isError).toBeUndefined();
  const open = await show(ref);
  expect(open.issue.status).toBe("open");
  await a.event("session_shutdown", {});
  const kept = (await show(ref)).issue;
  expect(kept.status).toBe("open");
  expect(kept.metadata["todo.session"]).toBe(sid);
  expect(kept.revision).toBe(open.issue.revision);
  throttled = false;
  const resumed = await host({ sid, entries: a.entries });
  await later(async () => {
    await resumed.event("session_start", { reason: "resume" });
    await eventually(async () => (await show(ref)).issue.status, "closed");
  });
});

