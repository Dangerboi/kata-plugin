import { expect, test } from "bun:test";
import { mkdirSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { piFixture } from "./pi-fixture";

// A plan made in the Kata project of another repo's folder (`todo init` with `workspace`), and the lead's line when its work is in such a folder.
// The rules are tested in tests/core/workspace-plans.test.ts; these tests drive them through pi's todo tool and its tool_call events.
const { scratch, cwd, kata, show, unique, host } = piFixture();
const start = async (options: { before?: (args: string[], opts: any) => unknown } = {}) => {
  const app = await host(options);
  await app.event("session_start", { reason: "startup" });
  return app;
};
const children = async (parent: string) => (await show(parent)).children ?? [];

// pi's own /todo command: `ref` and `workspace` answer the person through notify and change nothing the model is sent.
const said = (app: { notices: any[][] }) => String(app.notices.at(-1)?.[0] ?? "");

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
