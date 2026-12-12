import { expect, test } from "bun:test";
import { mkdirSync } from "node:fs";
import path from "node:path";
import { v2Fixture } from "./v2-fixture";

// omp's `/todo workspace <folder>`: the session's first plan is made in the Kata project that folder's `.kata.toml` names.
const { scratch, kata, show, unique, host } = v2Fixture();

async function otherRepo() {
  const project = `v2other${unique()}`, folder = path.join(scratch, `repo-${unique()}`); mkdirSync(folder);
  await kata(["init", "--project", project, "--json"], folder);
  return { folder, project };
}
const notified = (app: { notices: any[][] }) => String(app.notices.at(-1)?.[0] ?? "");

test("/todo workspace before the first plan makes the plan in that folder's project", async () => {
  const other = await otherRepo();
  const app = host(); await app.event("session_start");
  await app.event("input", { text: `/todo workspace ${other.folder}`, source: "interactive" });
  expect(notified(app)).toContain(`is now this plan's parent, in ${other.project}`);
  const parent = await app.init(["First task there"]);
  expect(parent.startsWith(`${other.project}#`)).toBe(true);
  expect((await show(parent)).children.map((c: any) => c.title)).toEqual(["First task there"]);
});

test("/todo workspace after the session has planned keeps the plan where it is", async () => {
  const other = await otherRepo();
  const app = host(); await app.event("session_start");
  const parent = await app.init(["Planned here first"]);
  await app.event("input", { text: `/todo workspace ${other.folder}`, source: "interactive" });
  expect(notified(app)).toContain(`This plan has had tasks, so it stays in ${parent.split("#")[0]}`);
  expect((await show(parent)).issue.status).toBe("open");
});
