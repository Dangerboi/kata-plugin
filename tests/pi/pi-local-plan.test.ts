import { expect, test } from "bun:test";
import { mkdirSync } from "node:fs";
import path from "node:path";
import { piFixture } from "./pi-fixture";

// A session-local plan and its blockers across a resume, and the comment a done leaves on the closed task.
const { outside, show, host, down, evidence, message, commentsOf, sessionParents, issue, kata, scratch } = piFixture();

test("local plan and blockers survive extension recreation through session entries", async () => {
  const app = await host({ cwd: outside, before: down }); await app.event("session_start", { reason: "startup" });
  await app.init(["Durable local first", "Durable local second"]);
  await app.call({ op: "block", reason: "Waiting on a durable dependency" });
  const entries = JSON.parse(JSON.stringify(app.entries));
  const resumed = await host({ cwd: outside, before: down, sid: app.sid, entries }); await resumed.event("session_start", { reason: "resume" });
  const view = await resumed.call({ op: "view" });
  expect(view.content[0].text).toContain("Waiting on a durable dependency");
  expect(view.details.kata.phases[0].tasks.map((t: any) => t.status)).toEqual(["blocked", "pending"]);
  const other = await host({ cwd: outside, before: down, entries }); await other.event("session_start", { reason: "startup" });
  expect((await other.call({ op: "view" })).content[0].text).toContain("No todo plan");
});

test("a done plan task keeps its message and evidence as a comment, not only as the close reason", async () => {
  const app = await host(); await app.event("session_start", { reason: "startup" });
  const ref = await app.init(["Write widget tests"]);
  expect((await app.call({ op: "done", task: "Write widget tests", message, evidence })).isError).toBeUndefined();
  const child = (await show(ref)).children[0];
  expect(child.status).toBe("closed");
  expect(await commentsOf(child.short_id)).toEqual([`Done: ${message}\nEvidence: ${evidence.join(", ")}`]);
});

// Kata answers its probe and fails the one search for the session's own parent.
const parentSearch = (args: string[]) => args[0] === "list" && args.includes("--meta");

test("a first plan is local when only the search for the session's parent fails, and its replay keeps the body and records once", async () => {
  let failing = true;
  const app = await host({ before: args => failing && parentSearch(args) ? down() : undefined });
  await app.event("session_start", { reason: "startup" });
  const planned = await app.call({ op: "init", items: ["Kept while unreachable"], body: "Why this plan exists." });
  expect(planned.isError).toBeUndefined();
  expect(planned.content[0].text).toContain("Session-local plan");
  failing = false;
  const replayed = await app.call({ op: "view" });
  await app.call({ op: "view" });
  const shown = await show(replayed.details.kata.parent);
  expect(shown.issue.body).toContain("Why this plan exists.");
  expect(shown.children.map((c: any) => c.title)).toEqual(["Kept while unreachable"]);
  expect(await sessionParents("pi", app.sid)).toHaveLength(1);
});

test("a call for a plan that does not exist yet leaves no error behind for the next view", async () => {
  const app = await host(); await app.event("session_start", { reason: "startup" });
  expect((await app.call({ op: "done", task: "Nothing" })).content[0].text).toContain("No todo plan yet");
  const view = (await app.call({ op: "view" })).content[0].text;
  expect(view).toContain("No todo plan.");
  expect(view).not.toContain("unavailable");
});

test("/kata refresh with no plan does not say it refreshed while Kata is unreachable", async () => {
  let failing = false;
  const app = await host({ before: () => failing ? down() : undefined });
  await app.event("session_start", { reason: "startup" });
  failing = true;
  await app.commands.get("kata").handler("refresh", app.ctx);
  expect(JSON.stringify(app.notices)).toContain("could not be refreshed");
});

test("/kata refresh does not say it refreshed when a ticket could not be read", async () => {
  const ticket = `pitest#${await issue("Unreadable at refresh")}`;
  let failing = false;
  const app = await host({ before: args => failing && args[0] === "show" && args.includes(ticket) ? down() : undefined });
  await app.event("session_start", { reason: "startup" });
  await app.init([`${ticket}: follow it`, "Plain step"]);
  failing = true;
  await app.commands.get("kata").handler("refresh", app.ctx);
  expect(JSON.stringify(app.notices)).toContain("could not be refreshed");
});

test("an init body with only ticket steps is told as not kept, and the plan replays", async () => {
  const folder = path.join(scratch, "spaced");
  mkdirSync(folder);
  await kata(["init", "--project", "Late App", "--json"], folder);
  const made = await kata(["create", "Spaced ticket", "--json"], folder);
  const ticket = `Late App#${(made.issue ?? made).short_id}`;
  let failing = false;
  const app = await host({ before: () => failing ? down() : undefined });
  await app.event("session_start", { reason: "startup" });
  failing = true;
  await app.call({ op: "init", items: [`${ticket}: follow it`], body: "Nowhere to go." });
  await app.call({ op: "done", task: `${ticket}: follow it` });
  failing = false;
  const appended = await app.call({ op: "append", items: ["A plain step"] });
  expect(appended.isError).toBeUndefined();
  const told = appended.content[0].text + (await app.call({ op: "view" })).content[0].text;
  expect(told).toContain("body was not kept");
  expect(told).toContain("was completed while Kata was unreachable");
  expect(told).not.toContain("item:");
});

test("todo view names the outage while Kata is unreachable, and not once it is back", async () => {
  let failing = true;
  const app = await host({ before: () => failing ? down() : undefined });
  await app.event("session_start", { reason: "startup" });
  expect((await app.call({ op: "view" })).content[0].text).toContain("Kata is unreachable");
  failing = false;
  expect((await app.call({ op: "view" })).content[0].text).not.toContain("unreachable");
});

type Row = { uid: string; title: string; metadata: Record<string, unknown>; blocked_by?: { uid: string }[] };
// Links go to the nearest earlier phase with an open step: one completed offline is open again after the replay unless its proof closes it.
for (const { name, steps, proof, waitsOn, status } of [
  { name: "a step completed without evidence, and stays in progress", steps: ["Verify", "Release"], proof: {}, waitsOn: "Verify", status: "in_progress" },
  { name: "a step whose proof is too short to close it", steps: ["V", "Release"], proof: { message: "k", evidence: ["x"] }, waitsOn: "V", status: "in_progress" },
  { name: "a step completed without evidence, not on the open phase before it", steps: ["Design", "Verify", "Release"], proof: {}, waitsOn: "Verify", status: "pending" },
  { name: "the open phase before a step closed with its evidence", steps: ["Design", "Verify", "Release"], proof: { message, evidence }, waitsOn: "Design", status: "pending" },
]) test(`after an outage the last phase waits in Kata on ${name}`, async () => {
  let offline = true;
  const app = await host({ before: () => offline ? down() : undefined });
  await app.event("session_start", { reason: "startup" });
  await app.call({ op: "init", list: steps.map(step => ({ phase: `${step} phase`, items: [step] })) });
  await app.call({ op: "done", task: steps.at(-2), ...proof });
  offline = false;
  const { parent } = (await app.call({ op: "view" })).details.kata;
  const children: Row[] = (await show(parent)).children;
  const row = (title: string) => children.find(c => c.title === title)!;
  expect(row("Release").blocked_by?.map(b => b.uid)).toEqual([row(waitsOn).uid]);
  expect(row("Release").metadata["todo.status"]).toBe(status);
});
