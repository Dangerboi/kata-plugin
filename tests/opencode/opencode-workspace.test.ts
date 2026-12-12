import { expect, test } from "bun:test";
import { mkdirSync } from "node:fs";
import path from "node:path";
import { unique } from "../support/kata-fixture";
import { openCodeKata, todos, write } from "./opencode-fixture";

// todowrite's `workspace` on a session's first call: the plan is made in the Kata project that folder's `.kata.toml` names.
const { kata, scratch, startLead, childrenOf } = openCodeKata("opencode-workspace");

test("a first todowrite with workspace makes the plan in that folder's project", async () => {
  const project = `ocother${unique()}`, folder = path.join(scratch, `repo-${unique()}`); mkdirSync(folder);
  await kata(["init", "--project", project, "--json"], folder);
  const { host, id } = await startLead();
  const result = await write(host, id, { ...todos(["Planned in the other repo", "pending"]), workspace: folder });
  expect(result.status, result.text).toBe("completed");
  const parent = result.text.match(new RegExp(`${project}#[a-z0-9]+`))?.[0];
  expect(parent, result.text).toBeDefined();
  expect((await childrenOf(parent!)).map(c => c.title)).toEqual(["Planned in the other repo"]);
});
