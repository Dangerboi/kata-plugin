import { beforeEach, expect, test } from "bun:test";
import { writeFileSync } from "node:fs";
import path from "node:path";
import { teammateFor } from "../../core/delegates";
import { mirror } from "../../plugins/infinitary/src/mirror";
import { realKata } from "../support/kata-fixture";

const store = realKata({ prefix: "infinitary", author: "actor-a", project: "v2test", adopt: true });
const file = path.join(store.scratch, "board.json");
const tasks: Record<string, any> = {};
function task(id: string, extra = {}) {
  return tasks[id] = { id, key: "INF-" + id, title: "Implement " + id, goal: "Goal for " + id,
    children: { total: 0 }, projectId: "p", kind: "work", status: "open", ...extra };
}
function board(links: any[] = []) {
  const projects = [{ id: "p", name: "v2alpha", repo: { name: "shop" } }, { id: "s", name: "v2other", repo: null }];
  const rows = Object.values(tasks).filter(t => !t.absent).map(t => ({ ...t, goal: null }));
  writeFileSync(file, JSON.stringify({ tasks, board: { tasks: rows, projects, links }, repos: [{ name: "shop", path: store.cwd }] }));
}
beforeEach(() => {
  writeFileSync(path.join(store.scratch, "bin", "infinitary-axi"), `#!/usr/bin/env node
const fs = require("node:fs");
const file = ${JSON.stringify(file)};
const data = JSON.parse(fs.readFileSync(file));
const [, , command, channel, id] = process.argv;
if (command === "watch") {
  if (!fs.existsSync(file+".started")) {
    fs.writeFileSync(file+".started", "");
    console.error("app closed");
    process.exit(1);
  }
  if (process.argv.includes("first")) {
    data.tasks.node.status = "done";
    data.tasks.node.outcome = "The changed board was read";
    data.board.tasks.find(t => t.id === "node").status = "done";
    fs.writeFileSync(file, JSON.stringify(data));
    console.log(JSON.stringify({ cursor: "second", changes: [{}] }));
  } else if (process.argv.includes("second")) {
    console.error("fixture complete");
    process.exit(1);
  } else console.log(JSON.stringify({ cursor: "first", changes: [] }));
} else {
  const value = channel === "inf:tasks:board" ? data.board : channel === "inf:repos:list" ? data.repos : data.tasks[id];
  console.log(JSON.stringify({ channel, value }));
}
`, { mode: 0o755 });
});
async function list() {
  return (await store.kata(["list", "--all", "--status", "all", "--meta", "infinitary.task", "--json"])).issues;
}
async function issue(id: string) {
  const matches = (await list()).filter((i: any) => i.metadata["infinitary.task"] === id);
  expect(matches).toHaveLength(1);
  return matches[0];
}

test("links parts, claims on start, follows a removed wait and closes children before their parent", async () => {
  task("parent", { children: { total: 2 } });
  task("one", { parentId: "parent" });
  task("two", { parentId: "parent" });
  task("review", { reviewOf: "one" });
  task("question", { kind: "question" });
  board([{ type: "blocks", fromId: "one", toId: "two" }]);
  await mirror();
  expect(await list()).toHaveLength(3);
  const one = await issue("one");
  expect(one.body).toBe("Goal for one");
  expect(one.parent.short_id).toBe((await issue("parent")).short_id);
  expect((await issue("two")).blocked_by[0].short_id).toBe(one.short_id);
  Object.assign(tasks.one, { status: "active", assignee: "Alice" });
  board();
  await mirror();
  expect((await issue("parent")).status).toBe("open");
  expect((await issue("two")).blocked_by ?? []).toHaveLength(0);
  expect((await issue("one")).owner).toBeTruthy();
  expect((await issue("one")).metadata.teammate).toBe(teammateFor("one", undefined, "Alice"));
  Object.assign(tasks.parent, { status: "done", closedReason: "finished", closing: { note: "All parts delivered" } });
  const url = "https://github.com/example/shop/pull/42";
  Object.assign(tasks.one, { status: "done", delivery: { pullRequests: [{ merged: true, url }] } });
  Object.assign(tasks.two, { assignee: "Bob", status: "done", outcome: "Delivered second part" });
  board();
  await mirror();
  expect((await issue("two")).metadata.teammate).toBe(teammateFor("two", undefined, "Bob"));
  expect(JSON.stringify(await store.closesOf(one.short_id))).toContain(url);
  expect((await store.closesOf((await issue("two")).short_id))[0].payload.evidence).toEqual([{ type: "external", account: "Infinitary task INF-two" }]);
  expect((await issue("parent")).status).toBe("closed");
});

test("reviews failures, missing results and refused evidence once, and closes deliberate drops", async () => {
  task("verify");
  task("stale");
  task("plan", { status: "done", outcome: "Plan delivered" });
  task("carried", { status: "done", closedReason: "superseded", outcome: "Partial work" });
  task("mate", { firstmate: "handed", status: "done", closedReason: "finished", closing: { note: "Published report" } });
  task("empty", { status: "done", closedReason: "finished", closing: { note: "No delivery facts" } });
  task("failed", { parentId: "plan", status: "dropped", closedReason: "failed" });
  task("drop", { status: "dropped", closedReason: "superseded", replacedBy: "INF-new" });
  task("facts", { status: "done", closing: { facts: [{ text: "Checked export output" }] } });
  board();
  await mirror();
  await store.text(["meta", "set", (await issue("verify")).uid, "verify.required", "true", "--json-value"]);
  Object.assign(tasks.stale, { absent: true, status: "done", outcome: "Off board" });
  Object.assign(tasks.verify, { status: "done", outcome: "Ready for confirmation" });
  board();
  await mirror();
  await mirror();
  for (const id of ["failed", "empty", "verify", "facts", "plan", "carried"]) {
    const row = await issue(id);
    expect(row.status).toBe("open");
    expect(row.labels).toContain("needs-review");
    expect(await store.commentsOf(row.uid)).toHaveLength(1);
  }
  expect((await issue("drop")).closed_reason).toBe("wontfix");
  expect((await issue("mate")).status).toBe("closed");
  expect((await issue("stale")).status).toBe("open");
});

test("uses the bound workspace, default with label, or project name", async () => {
  process.env.KATA_DEFAULT_PROJECT = "v2test";
  task("default", { projectId: "s" });
  task("bound");
  board();
  await mirror();
  expect((await issue("bound")).labels).toEqual(["infinitary"]);
  expect((await issue("default")).labels).toContain("v2other");
  await store.text(["close", (await issue("bound")).qualified_id, "--wontfix", "--message",
    "A manual close while the task is active should be undone by the next board read."]);
  const bound = await issue("bound");
  await store.text(["label", "rm", bound.uid, "infinitary"]);
  tasks.bound.title = "Renamed";
  delete process.env.KATA_DEFAULT_PROJECT;
  task("named", { projectId: "s" });
  board();
  await mirror();
  expect((await issue("bound")).uid).toBe(bound.uid);
  expect((await issue("bound")).status).toBe("open");
  expect((await issue("named")).qualified_id).toStartWith("v2other#");
});

test("Node bundle retries a closed app and reads changes after the initial cursor", async () => {
  task("node");
  board();
  const preload = path.join(store.scratch, "retry.mjs");
  writeFileSync(preload, `import timers from "node:timers/promises";
import { syncBuiltinESMExports } from "node:module";
let retries = 0;
timers.setTimeout = async () => { if (retries++) process.exit(0); };
syncBuiltinESMExports();`);
  const child = Bun.spawn(["node", "--import", preload, "plugins/infinitary/mirror.mjs"], { env: { ...process.env }, stderr: "pipe", stdout: "ignore" });
  try {
    const errors = await new Response(child.stderr).text();
    expect(errors).toContain("app closed");
    expect(errors).toContain("fixture complete");
    expect((await issue("node")).status).toBe("closed");
  } finally {
    child.kill();
    await child.exited;
  }
});

test("preserves a replaced parent and a manual wait when the board drops both", async () => {
  task("original");
  task("manual");
  task("blocker");
  task("part", { parentId: "original" });
  board();
  await mirror();
  const part = await issue("part");
  const manual = await issue("manual");
  const blocker = await issue("blocker");
  await store.text(["edit", part.uid, "--parent", manual.uid, "--blocked-by", blocker.uid]);
  tasks.part.parentId = "manual";
  tasks.part.assignee = "Alice";
  board([{ type: "blocks", fromId: "blocker", toId: "part" }]);
  await mirror();
  tasks.part.parentId = null;
  board();
  await mirror();
  const row = await issue("part");
  expect(row.parent.qualified_id).toBe(manual.qualified_id);
  expect(row.blocked_by[0].qualified_id).toBe(blocker.qualified_id);
  expect(row.owner).toBeTruthy();
});
