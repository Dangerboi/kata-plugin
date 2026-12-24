import { afterAll, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { delegatesFixture } from "./delegates-fixture";
import { hostTimers, later, unique } from "../support/kata-fixture";

// A plan made in the Kata project of another repo's folder (`todo init` with `workspace`), and the lead's line when its work is in such a folder.
// The hosts only pass these through; each keeps one test that its adapter does.
const { lead, show, kata, fault, ticketRef, PROJECT } = delegatesFixture();

type Lead = ReturnType<typeof lead>;
const call = (a: Lead, op: string, params: Record<string, unknown> = {}) => a.core.todo.apply(a.ctx, op, params);
const scratch = mkdtempSync(path.join(os.tmpdir(), "workspace-plans-"));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));
// A folder whose `.kata.toml` names a project of its own.
async function otherRepo() {
  const folder = path.join(scratch, `repo-${unique()}`), project = `wsother${unique()}`;
  mkdirSync(folder);
  await kata(["init", "--project", project, "--json"], folder);
  return { folder, project };
}
const children = async (parent: string) => (await show(parent)).children ?? [];
const planIn = (text: string, project: string) => text.match(new RegExp(`${project}#[a-z0-9]+`))![0];
const lineFor = (repo: { folder: string; project: string }) => `Kata: this work is in ${repo.project} (${repo.folder}); the plan is in ${PROJECT}. To plan there, call todo op=init with workspace: "${repo.folder}"`;
const write = (a: Lead, file: string) => a.core.tools.refGuard(a.ctx, { changes: [{ file, text: "x" }] });

test("init with workspace makes the plan's parent and tasks in the project that folder's .kata.toml names, with the body on the new parent", async () => {
  const other = await otherRepo();
  const a = lead();
  const result = await call(a, "init", { workspace: other.folder, items: ["Work in the other repo"], body: "Plan for the other repo." });
  expect(result.failed, result.text).toBeFalsy();
  const parent = planIn(result.text, other.project);
  expect((await children(parent)).map((c: { title: string }) => c.title)).toEqual(["Work in the other repo"]);
  expect((await show(parent)).issue.body).toBe("Plan for the other repo.");
});

test("init with workspace on a plan with open tasks is refused until replace, then closes them as replaced and retires the parent", async () => {
  const other = await otherRepo();
  const a = lead();
  const old = await a.plan(["Started here"]);
  const refused = await call(a, "init", { workspace: other.folder, items: ["Continue there"] });
  expect(refused.failed).toBeTruthy();
  expect(refused.text).toContain(`makes a new plan in ${other.project}`);
  expect((await children(old)).map((c: { status: string }) => c.status)).toEqual(["open"]);

  const moved = await call(a, "init", { workspace: other.folder, replace: true, items: ["Continue there"] });
  expect(moved.failed, moved.text).toBeFalsy();
  const [task] = await children(old);
  expect(task.status).toBe("closed");
  expect(task.closed_reason).toBe("wontfix");
  expect((await show(old)).issue.status).toBe("closed");
  expect((await show(old)).issue.closed_reason).toBe("wontfix");
  expect((await children(planIn(moved.text, other.project))).map((c: { title: string }) => c.title)).toEqual(["Continue there"]);
});

test("a list whose step cannot be read makes no parent in another workspace", async () => {
  const other = await otherRepo();
  const a = lead();
  fault.refuse = args => args[0] === "projects" && args[1] === "list" ? { code: 1, stdout: "", stderr: "list refused" } : undefined;
  const result = await call(a, "init", { workspace: other.folder, items: ["Claim App#gh78: fix it"] });
  expect(result.failed).toBeTruthy();
  expect((await a.view()).view?.parent).toBeUndefined();
});

test("a move whose new parent cannot be made leaves the old plan's tasks open", async () => {
  const other = await otherRepo();
  const a = lead();
  const old = await a.plan(["Keep me open"]);
  fault.refuse = args => args[0] === "create" && args.some(x => x.endsWith(other.folder)) ? { code: 1, stdout: "", stderr: "create refused" } : undefined;
  const failed = await call(a, "init", { workspace: other.folder, replace: true, items: ["Never made"] });
  expect(failed.failed).toBeTruthy();
  expect((await children(old)).map((c: { status: string }) => c.status)).toEqual(["open"]);
  expect((await show(old)).issue.status).toBe("open");
});

test("a close of an old task that fails during a move still moves the plan and tells the lead how to close it", async () => {
  const other = await otherRepo();
  const a = lead();
  const old = await a.plan(["Fails to close"]);
  const oldTask = (await children(old))[0].short_id;
  fault.refuse = args => args[0] === "close" && args[1].endsWith(`#${oldTask}`) ? { code: 1, stdout: "", stderr: "close refused for a reason of its own" } : undefined;
  const moved = await call(a, "init", { workspace: other.folder, replace: true, items: ["Moved anyway"] });
  expect(moved.failed, moved.text).toBeFalsy();
  expect(moved.text).toContain(`but closing ${PROJECT}#${oldTask} ("Fails to close") in ${PROJECT} failed`);
  expect(moved.text).toContain(`kata close ${PROJECT}#${oldTask} --wontfix`);
  expect((await children(planIn(moved.text, other.project))).map((c: { title: string }) => c.title)).toEqual(["Moved anyway"]);
});

test("an old task's close Kata defers during a move lands later, and the parent it left closes as wontfix", async () => {
  const other = await otherRepo();
  const a = lead();
  const timers = hostTimers(a.ctx);
  const old = await a.plan(["Deferred close"]);
  fault.throttled = args => args[0] === "close";
  const moved = await call(a, "init", { workspace: other.folder, replace: true, items: ["After the deferred close"] });
  expect(moved.failed, moved.text).toBeFalsy();
  expect((await show(old)).issue.status).toBe("open");
  fault.throttled = undefined;
  await later(async () => {
    for (const timer of [...timers]) timer.run();
    await call(a, "view");
    await a.core.tools.idle(5000);
  });
  expect((await show(old)).issue.status).toBe("closed");
  const shown = await show(old);
  expect(shown.issue.closed_reason).toBe("wontfix");
  expect((shown.labels ?? []).map((l: { label?: string }) => l.label ?? l)).not.toContain("needs-review");
  expect((await children(old))[0].closed_reason).toBe("wontfix");
});

test("the line about a folder's project is dropped once init moves the plan there", async () => {
  const other = await otherRepo();
  const a = lead();
  await a.plan(["Before the write"]);
  await write(a, path.join(other.folder, "a.ts"));
  const moved = await call(a, "init", { workspace: other.folder, replace: true, items: ["After the write"] });
  expect(moved.failed, moved.text).toBeFalsy();
  expect(moved.text).not.toContain("this work is in");
});

test("init with workspace naming the plan's own project keeps the plan", async () => {
  const a = lead();
  const parent = await a.plan(["Stay here"]);
  const again = await call(a, "init", { workspace: ".", items: ["Stay here"] });
  expect(again.failed, again.text).toBeFalsy();
  expect(again.text).toContain(parent);
});

test("init with workspace refuses a folder with no .kata.toml, and ref with workspace, changing nothing", async () => {
  const bare = path.join(scratch, `bare-${unique()}`);
  mkdirSync(bare);
  const other = await otherRepo();
  const a = lead();
  const none = await call(a, "init", { workspace: bare, items: ["Nowhere"] });
  expect(none.failed).toBeTruthy();
  expect(none.text).toContain("has no .kata.toml naming a Kata project");
  const ticket = await ticketRef("Existing parent");
  const both = await call(a, "init", { workspace: other.folder, ref: ticket, items: ["Both"] });
  expect(both.failed).toBeTruthy();
  expect(both.text).toContain("ref or workspace, not both");
  expect(await children(ticket)).toHaveLength(0);
});

test("a write in another project's folder tells the lead once per project on its next todo result, with how to plan there", async () => {
  const [other, third] = [await otherRepo(), await otherRepo()];
  const a = lead();
  await a.plan(["Edit the other repo"]);
  await write(a, path.join(a.ctx.cwd, "here.ts"));
  await write(a, path.join(other.folder, "src", "a.ts"));
  expect((await call(a, "view")).text).toContain(lineFor(other));
  await a.core.tools.refGuard(a.ctx, { changes: [{ file: path.join(other.folder, "b.ts"), text: "b", old: "a" }] });
  await write(a, path.join(third.folder, "c.ts"));
  const view = (await call(a, "view")).text;
  expect(view).toContain(lineFor(third));
  expect(view).not.toContain(lineFor(other));
  expect(view).not.toContain(`this work is in ${PROJECT}`);
});

test("a shell call that names another project's folder tells the lead, also once that folder gets its .kata.toml after a first call", async () => {
  const a = lead();
  await a.plan(["Run in the other repo"]);
  const folder = path.join(scratch, `late-${unique()}`), project = `wslate${unique()}`;
  mkdirSync(folder);
  await a.core.tools.refGuard(a.ctx, { shell: { command: "ls", cwd: folder } });
  expect((await call(a, "view")).text).not.toContain("this work is in");
  await kata(["init", "--project", project, "--json"], folder);
  await a.core.tools.refGuard(a.ctx, { shell: { command: "ls", cwd: folder } });
  expect((await call(a, "view")).text).toContain(lineFor({ folder, project }));
});

test("a plan under a parent named with ref gets no line about another project's folder", async () => {
  const other = await otherRepo();
  const a = lead();
  const ticket = await ticketRef("Tracker ticket");
  const result = await call(a, "init", { ref: ticket, items: ["Under the named parent"] });
  expect(result.failed, result.text).toBeFalsy();
  await write(a, path.join(other.folder, "a.ts"));
  expect((await call(a, "view")).text).not.toContain("this work is in");
});

test("init with a ref is refused while the plan has open items, and closes them as replaced with replace: true", async () => {
  const a = lead();
  const old = await a.plan(["Left behind"]);
  const ticket = await ticketRef("The other parent");
  const refused = await call(a, "init", { ref: ticket, items: ["Under the ticket"] });
  expect(refused.failed).toBeTruthy();
  expect(refused.text).toContain("Left behind");
  expect((await children(old)).map((c: { status: string }) => c.status)).toEqual(["open"]);
  expect((await children(ticket))).toEqual([]);

  const moved = await call(a, "init", { ref: ticket, replace: true, items: ["Under the ticket"] });
  expect(moved.failed, moved.text).toBeFalsy();
  const [task] = await children(old);
  expect([task.status, task.closed_reason]).toEqual(["closed", "wontfix"]);
  expect((await show(old)).issue.status).toBe("closed");
  expect((await children(ticket)).map((c: { title: string }) => c.title)).toEqual(["Under the ticket"]);
});

test("a quoted workspace folder names the folder inside the quotes, and a missing one is refused by name", async () => {
  const other = await otherRepo();
  const a = lead();
  const missing = `${other.folder}-typo`;
  const refused = await call(a, "init", { workspace: missing, items: ["Nowhere"] });
  expect(refused.failed).toBeTruthy();
  expect(refused.text).toContain(`${missing} does not exist`);
  const made = await call(a, "init", { workspace: `"${other.folder}"`, items: ["Quoted"] });
  expect(made.failed, made.text).toBeFalsy();
  expect(planIn(made.text, other.project)).toBeTruthy();
});

test("a folder linked after the session found it unlinked gets its plan in the linked project, not a new one", async () => {
  const folder = path.join(scratch, `late-${unique()}`), project = `wslate${unique()}`;
  mkdirSync(folder);
  expect(Bun.spawnSync(["git", "init", "-q"], { cwd: folder }).exitCode).toBe(0);
  const a = lead();
  a.ctx.cwd = folder;
  await a.view();
  await kata(["init", "--project", project, "--json"], folder);
  const made = await call(a, "init", { items: ["After the link"] });
  expect(made.failed, made.text).toBeFalsy();
  expect(planIn(made.text, project)).toBeTruthy();
});

test("init with a ref whose new parent cannot be adopted closes nothing", async () => {
  const a = lead();
  const old = await a.plan(["Still mine"]);
  const ticket = await ticketRef("Unadoptable parent");
  await kata(["claim", ticket, "--ttl", "1h", "--json"]);
  fault.refuse = args => args[0] === "assign" ? { code: 1, stdout: "", stderr: "expiry drop refused" } : undefined;
  try { expect((await call(a, "init", { ref: ticket, replace: true, items: ["Never there"] })).failed).toBeTruthy(); }
  finally { fault.refuse = undefined; }
  expect((await children(old)).map((c: { status: string }) => c.status)).toEqual(["open"]);
});

test("a deleted explicit parent does not block an init with a ref naming another", async () => {
  const a = lead();
  const first = await ticketRef("Deleted parent"), next = await ticketRef("Next parent");
  expect((await call(a, "init", { ref: first, items: ["Under the first"] })).failed).toBeFalsy();
  await kata(["delete", first, "--force", "--confirm", `DELETE ${first}`, "--json"]);
  const moved = await call(a, "init", { ref: next, replace: true, items: ["Under the next"] });
  expect(moved.failed, moved.text).toBeFalsy();
  expect((await children(next)).map((c: { title: string }) => c.title)).toEqual(["Under the next"]);
});

test("a workspace that names a file is refused", async () => {
  const other = await otherRepo();
  const a = lead();
  const file = path.join(other.folder, ".kata.toml");
  const refused = await call(a, "init", { workspace: file, items: ["In a file"] });
  expect(refused.text).toContain(`${file} is a file`);
});

test("a folder linked mid-session gets the plan although a default project is set", async () => {
  const folder = path.join(scratch, `default-${unique()}`), project = `wsdefault${unique()}`;
  mkdirSync(folder);
  expect(Bun.spawnSync(["git", "init", "-q"], { cwd: folder }).exitCode).toBe(0);
  process.env.KATA_DEFAULT_PROJECT = PROJECT;
  try {
    const a = lead();
    a.ctx.cwd = folder;
    await a.view();
    await kata(["init", "--project", project, "--json"], folder);
    const made = await call(a, "init", { items: ["After the link"] });
    expect(planIn(made.text, project)).toBeTruthy();
  } finally { delete process.env.KATA_DEFAULT_PROJECT; }
});
