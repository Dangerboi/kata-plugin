import { expect, test } from "bun:test";
import { mkdirSync } from "node:fs";
import path from "node:path";
import { eventually, later } from "../support/kata-fixture";
import { siblingThrottle } from "../support/kata-errors";
import { piFixture } from "./pi-fixture";

// A plan made in the Kata project of another repo's folder (`todo init` with `workspace`), and the lead's line when its work is in such a folder.
const { scratch, kata, show, issue, unique, host } = piFixture();
const start = async (options: { before?: (args: string[], opts: any) => unknown } = {}) => {
  const app = await host(options);
  await app.event("session_start", { reason: "startup" });
  return app;
};
const textOf = (result: any): string => result.content[0].text;
// A folder whose `.kata.toml` names a project of its own.
async function otherRepo(project = `piother${unique()}`) {
  const folder = path.join(scratch, `repo-${unique()}`); mkdirSync(folder);
  await kata(["init", "--project", project, "--json"], folder);
  return { folder, project };
}
const children = async (parent: string) => (await show(parent)).children ?? [];

test("init with workspace makes the plan's parent and tasks in the project that folder's .kata.toml names", async () => {
  const other = await otherRepo();
  const app = await start();
  const result = await app.call({ op: "init", workspace: other.folder, items: ["Work in the other repo"] });
  expect(result.isError).toBeUndefined();
  const parent = textOf(result).match(new RegExp(`${other.project}#[a-z0-9]+`))?.[0];
  expect(parent).toBeDefined();
  expect((await children(parent!)).map((c: any) => c.title)).toEqual(["Work in the other repo"]);
});

test("init with workspace on a plan with open tasks is refused until replace, then closes them as replaced and retires the parent", async () => {
  const other = await otherRepo();
  const app = await start();
  const first = textOf(await app.call({ op: "init", items: ["Started here"] }));
  const old = first.match(/pitest#[a-z0-9]+/)![0];
  const refused = await app.call({ op: "init", workspace: other.folder, items: ["Continue there"] });
  expect(refused.isError).toBe(true);
  expect(textOf(refused)).toContain(`makes a new plan in ${other.project}`);
  expect((await children(old)).map((c: any) => c.status)).toEqual(["open"]);

  const moved = await app.call({ op: "init", workspace: other.folder, replace: true, items: ["Continue there"] });
  expect(moved.isError).toBeUndefined();
  const [task] = await children(old);
  expect(task.status).toBe("closed");
  expect(task.closed_reason).toBe("wontfix");
  expect((await show(old)).issue.status).toBe("closed");
  expect((await show(old)).issue.closed_reason).toBe("wontfix");
  const parent = textOf(moved).match(new RegExp(`${other.project}#[a-z0-9]+`))![0];
  expect((await children(parent)).map((c: any) => c.title)).toEqual(["Continue there"]);
});

test("init with workspace and body gives the new parent the body and its tasks", async () => {
  const other = await otherRepo();
  const app = await start();
  await app.call({ op: "init", items: ["Before the move"] });
  const moved = await app.call({ op: "init", workspace: other.folder, replace: true, body: "Plan for the other repo.", items: ["After the move"] });
  expect(moved.isError, textOf(moved)).toBeUndefined();
  const parent = textOf(moved).match(new RegExp(`${other.project}#[a-z0-9]+`))![0];
  expect((await show(parent)).issue.body).toBe("Plan for the other repo.");
  expect((await children(parent)).map((c: any) => c.title)).toEqual(["After the move"]);
});

test("a move whose new parent cannot be made leaves the old plan's tasks open", async () => {
  const other = await otherRepo();
  const app = await start({ before: (args: string[], opts: any) => args[0] === "create" && opts.cwd === other.folder ? { code: 1, stdout: "", stderr: "create refused" } : undefined });
  const old = textOf(await app.call({ op: "init", items: ["Keep me open"] })).match(/pitest#[a-z0-9]+/)![0];
  const failed = await app.call({ op: "init", workspace: other.folder, replace: true, items: ["Never made"] });
  expect(failed.isError).toBe(true);
  expect((await children(old)).map((c: any) => c.status)).toEqual(["open"]);
  expect((await show(old)).issue.status).toBe("open");
});

test("a close of an old task that fails during a move still moves the plan and tells the lead how to close it", async () => {
  const other = await otherRepo();
  let oldTask = "";
  const app = await start({ before: (args: string[]) => args[0] === "close" && oldTask && args[1].endsWith(`#${oldTask}`) ? { code: 1, stdout: "", stderr: "close refused for a reason of its own" } : undefined });
  const old = textOf(await app.call({ op: "init", items: ["Fails to close"] })).match(/pitest#[a-z0-9]+/)![0];
  oldTask = (await children(old))[0].short_id;
  const moved = await app.call({ op: "init", workspace: other.folder, replace: true, items: ["Moved anyway"] });
  expect(moved.isError, textOf(moved)).toBeUndefined();
  expect(textOf(moved)).toContain(`but closing pitest#${oldTask} ("Fails to close") in pitest failed`);
  expect(textOf(moved)).toContain(`kata close pitest#${oldTask} --wontfix`);
  const parent = textOf(moved).match(new RegExp(`${other.project}#[a-z0-9]+`))![0];
  expect((await children(parent)).map((c: any) => c.title)).toEqual(["Moved anyway"]);
});

test("an old task's close Kata defers during a move lands later, and the parent it left closes as wontfix naming the new plan", async () => {
  const other = await otherRepo();
  let throttle = false;
  const app = await start({ before: (args: string[]) => args[0] === "close" && throttle ? siblingThrottle() : undefined });
  const old = textOf(await app.call({ op: "init", items: ["Deferred close"] })).match(/pitest#[a-z0-9]+/)![0];
  throttle = true;
  const moved = await app.call({ op: "init", workspace: other.folder, replace: true, items: ["After the deferred close"] });
  expect(moved.isError, textOf(moved)).toBeUndefined();
  expect((await show(old)).issue.status).toBe("open");
  throttle = false;
  await later(async () => {
    await app.call({ op: "view" });
    await eventually(async () => (await show(old)).issue.status, "closed");
  });
  const shown = await show(old);
  expect(shown.issue.closed_reason).toBe("wontfix");
  expect((shown.labels ?? []).map((l: any) => l.label ?? l)).not.toContain("needs-review");
  expect((await children(old))[0].closed_reason).toBe("wontfix");
});

test("the line about a folder's project is dropped once init moves the plan there", async () => {
  const other = await otherRepo();
  const app = await start();
  await app.call({ op: "init", items: ["Before the write"] });
  await app.event("tool_call", { toolName: "write", input: { path: path.join(other.folder, "a.ts"), content: "x" } });
  const moved = await app.call({ op: "init", workspace: other.folder, replace: true, items: ["After the write"] });
  expect(moved.isError, textOf(moved)).toBeUndefined();
  expect(textOf(moved)).not.toContain("this work is in");
});

test("init with workspace naming the plan's own project keeps the plan", async () => {
  const app = await start();
  const first = textOf(await app.call({ op: "init", items: ["Stay here"] }));
  const parent = first.match(/pitest#[a-z0-9]+/)![0];
  const again = await app.call({ op: "init", workspace: ".", items: ["Stay here"] });
  expect(again.isError).toBeUndefined();
  expect(textOf(again)).toContain(parent);
});

test("init with workspace refuses a folder with no .kata.toml, and ref with workspace, changing nothing", async () => {
  const bare = path.join(scratch, `bare-${unique()}`); mkdirSync(bare);
  const other = await otherRepo();
  const app = await start();
  const none = await app.call({ op: "init", workspace: bare, items: ["Nowhere"] });
  expect(none.isError).toBe(true);
  expect(textOf(none)).toContain("has no .kata.toml naming a Kata project");
  const ticket = await issue("Existing parent");
  const both = await app.call({ op: "init", workspace: other.folder, ref: `pitest#${ticket}`, items: ["Both"] });
  expect(both.isError).toBe(true);
  expect(textOf(both)).toContain("ref or workspace, not both");
  expect((await children(`pitest#${ticket}`)).length).toBe(0);
});

test("a write in another project's folder tells the lead once on its next todo result, with how to plan there", async () => {
  const other = await otherRepo(), third = await otherRepo();
  const app = await start();
  await app.call({ op: "init", items: ["Edit the other repo"] });
  const lineFor = (repo: { folder: string; project: string }) => `Kata: this work is in ${repo.project} (${repo.folder}); the plan is in pitest. To plan there, call todo op=init with workspace: "${repo.folder}"`;
  await app.event("tool_call", { toolName: "write", input: { path: path.join(scratch, "here.ts"), content: "x" } });
  await app.event("tool_call", { toolName: "write", input: { path: path.join(other.folder, "src", "a.ts"), content: "x" } });
  await eventually(async () => textOf(await app.call({ op: "view" })).includes(lineFor(other)), true);
  // Told once per project: a second write there adds nothing, while a third project's write is told.
  await app.event("tool_call", { toolName: "edit", input: { path: path.join(other.folder, "b.ts"), edits: [{ oldText: "a", newText: "b" }] } });
  await app.event("tool_call", { toolName: "write", input: { path: path.join(third.folder, "c.ts"), content: "x" } });
  let view = "";
  await eventually(async () => (view = textOf(await app.call({ op: "view" }))).includes(lineFor(third)), true);
  expect(view).not.toContain(lineFor(other));
  expect(view).not.toContain("this work is in pitest");
});

test("a shell call that names another project's folder tells the lead, also once that folder gets its .kata.toml after a first call", async () => {
  const app = await start();
  await app.call({ op: "init", items: ["Run in the other repo"] });
  const folder = path.join(scratch, `late-${unique()}`), project = `pilate${unique()}`; mkdirSync(folder);
  await app.event("tool_call", { toolName: "bash", input: { command: "ls", cwd: folder } });
  expect(textOf(await app.call({ op: "view" }))).not.toContain("this work is in");
  await kata(["init", "--project", project, "--json"], folder);
  await app.event("tool_call", { toolName: "bash", input: { command: "ls", cwd: folder } });
  expect(textOf(await app.call({ op: "view" }))).toContain(`Kata: this work is in ${project} (${folder}); the plan is in pitest.`);
});

test("a plan under a parent named with ref gets no line about another project's folder", async () => {
  const other = await otherRepo();
  const app = await start();
  const ticket = await issue("Tracker ticket");
  await app.call({ op: "init", ref: `pitest#${ticket}`, items: ["Under the named parent"] });
  await app.event("tool_call", { toolName: "write", input: { path: path.join(other.folder, "a.ts"), content: "x" } });
  expect(textOf(await app.call({ op: "view" }))).not.toContain("this work is in");
});
