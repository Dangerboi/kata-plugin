import { expect, test } from "bun:test";
import { mkdirSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { eventually } from "../support/kata-fixture";
import { piFixture } from "./pi-fixture";

// A plan made in the Kata project of another repo's folder (`todo init` with `workspace`), and the lead's line when its work is in such a folder.
// The rules are tested in tests/core/workspace-plans.test.ts; these tests drive them through pi's todo tool and its tool_call events.
const { scratch, cwd, kata, show, unique, host, issue } = piFixture();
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

// pi's own /todo command: `ref` and `workspace` answer the person through notify and change nothing the model is sent.
const said = (app: { notices: any[][] }) => String(app.notices.at(-1)?.[0] ?? "");

test("/todo ref with a short id makes that issue the plan's parent", async () => {
  const short = await issue("Short ref parent");
  const app = await start();
  await app.command(`ref ${short}`);
  expect(said(app)).toBe(`pitest#${short} is now this plan's parent.`);
  expect(app.messages).toEqual([]);
  await app.call({ op: "init", items: ["Under the pinned parent"] });
  expect((await children(`pitest#${short}`)).map((c: any) => c.title)).toEqual(["Under the pinned parent"]);
});

for (const [name, base, folderFor] of [
  ["a relative folder", () => scratch, (abs: string) => path.relative(cwd, abs)],
  ["a ~ folder", () => os.homedir(), (abs: string) => `~/${path.relative(os.homedir(), abs)}`],
] as const) {
  test(`/todo workspace with ${name} plans in that folder's project`, async () => {
    // The test process's home is the run's throwaway one: a folder is never made in the machine's own home.
    expect(path.resolve(base()).startsWith(process.env.KATA_TEST_ROOT!)).toBe(true);
    const folder = path.join(base(), `ws-${unique()}`), project = `piws${unique()}`;
    mkdirSync(folder, { recursive: true });
    await kata(["init", "--project", project, "--json"], folder);
    const app = await start();
    await app.command(`workspace ${folderFor(folder)}`);
    expect(said(app)).toContain(`is now this plan's parent, in ${project}`);
    const parent = said(app).split(" ")[0];
    expect(parent.startsWith(`${project}#`)).toBe(true);
    await app.call({ op: "init", items: ["Work there"] });
    expect((await children(parent)).map((c: any) => c.title)).toEqual(["Work there"]);
  });
}
