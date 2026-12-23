import { describe, expect, spyOn, test } from "bun:test";
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { teammateFor } from "../../core/delegates";
import { LIMITS } from "../../core/limits";
import { mirror } from "../../plugins/infinitary/src/mirror";
import { expectRejection, realKata } from "../support/kata-fixture";

let store: ReturnType<typeof realKata>;
let file: string;
function mirrorTest(name: string, body: () => Promise<void>, timeout?: number) {
  describe(name, () => {
    const fixture = realKata({ prefix: "infinitary", author: "actor-a", project: "v2test", adopt: true });
    test("mirror", async () => {
      store = fixture;
      file = path.join(store.scratch, "board.json");
      installBoard();
      await body();
    }, timeout);
  });
}
let tasks: Record<string, any>;
function task(id: string, extra = {}) {
  return tasks[id] = { id, key: "INF-" + id, title: "Implement " + id, goal: "Goal for " + id,
    children: { total: 0 }, projectId: "p", kind: "work", status: "open", ...extra };
}
// `since` is what a detail read finds changed after the board was read: new fields, or null for a deleted task.
function board(links: any[] = [], since: Record<string, object | null> = {}) {
  const projects = [{ id: "p", name: "v2alpha", repo: { name: "shop" } }, { id: "s", name: "v2other", repo: null },
    { id: "hash", name: "v2#shop", repo: null }, { id: "r", name: "Needs Review", repo: null }];
  const rows = Object.values(tasks).filter(t => !t.absent).map(t => ({ ...t, goal: null }));
  const details = Object.fromEntries(Object.entries(tasks).filter(([id]) => since[id] !== null).map(([id, t]) => [id, { ...t, ...since[id] }]));
  writeFileSync(file, JSON.stringify({ tasks: details, board: { tasks: rows, projects, links }, repos: [{ name: "shop", path: store.cwd }] }));
}
function installBoard() {
  tasks = {};
  writeFileSync(path.join(store.scratch, "bin", "infinitary-axi"), `#!/usr/bin/env node
const fs = require("node:fs");
const file = ${JSON.stringify(file)};
const data = JSON.parse(fs.readFileSync(file));
const [, , command, channel, id] = process.argv;
const asked = command === "watch" ? process.argv.slice(2).join(" ") : "board";
if (command === "watch" || channel === "inf:tasks:board") fs.appendFileSync(file+".log", asked+"\\n");
// The bundle test's script: two board reads fail, 101 pushes land while the third is read, and the fifth follows a
// restarted app, whose cursors start over.
const reads = () => fs.readFileSync(file+".log", "utf8").split("\\n").filter(line => line === "board").length;
if (command === "watch") {
  if (!fs.existsSync(file+".started")) {
    fs.writeFileSync(file+".started", "");
    console.error("app closed");
    process.exit(1);
  }
  const head = reads() < 3 ? 0 : reads() < 4 ? 101 : 7;
  const at = process.argv.indexOf("--after");
  const after = at < 0 ? head : Number(process.argv[at + 1]);
  if (at >= 0 && after === head) {
    console.error("fixture complete");
    process.exit(1);
  }
  // One answer holds at most 100 changes, and its cursor reaches only the last of them. A cursor past the newest is lost.
  const reloaded = after > head, cursor = reloaded ? head : Math.min(head, after + 100);
  console.log(JSON.stringify({ reloaded, cursor: String(cursor), changes: Array(reloaded ? 0 : cursor - after).fill({}) }));
} else {
  if (channel === "inf:tasks:board" && data.tasks.node) {
    if (reads() < 3) { console.log("error: board unavailable\\ncode: BUSY"); process.exit(1); }
    if (reads() > 3) {
      Object.assign(data.tasks.node, { status: "done", outcome: "The changed board was read" });
      data.board.tasks.find(t => t.id === "node").status = "done";
      fs.writeFileSync(file, JSON.stringify(data));
    }
  }
  const value = channel === "inf:tasks:board" ? data.board : channel === "inf:repos:list" ? data.repos : data.tasks[id];
  // The real command prints its errors on stdout: this one for a task it no longer has, the others for a read it could not answer.
  if (!value) { console.log("error: " + JSON.stringify('Unknown task "' + id + '".') + "\\ncode: REFUSED"); process.exit(1); }
  const unreadable = value.unreadable === true ? "Infinitary is still answering an earlier command; run this again" : value.unreadable;
  if (unreadable) { console.log("error: " + unreadable + "\\ncode: BUSY"); process.exit(1); }
  // As the real detail does, a task's lists the tasks filed under it.
  if (channel === "inf:tasks:detail") value.parts ??= Object.entries(data.tasks).filter(([, t]) => t.parentId === id).map(([part]) => ({ id: part }));
  console.log(JSON.stringify({ channel, value }));
}
`, { mode: 0o755 });
}
async function list() {
  return (await store.kata(["list", "--all", "--status", "all", "--meta", "infinitary.task", "--json"])).issues;
}
async function issue(id: string) {
  const matches = (await list()).filter((i: any) => i.metadata["infinitary.task"] === id);
  expect(matches).toHaveLength(1);
  return matches[0];
}

mirrorTest("links parts, claims on start, follows a removed wait and closes children before their parent", async () => {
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
  Object.assign(tasks.one, { assignee: "Cara", status: "done", delivery: { pullRequests: [{ merged: true, url }] } });
  Object.assign(tasks.two, { assignee: "Bob", status: "done", outcome: "Delivered second part" });
  board();
  await mirror();
  expect((await issue("one")).metadata.teammate).toBe(teammateFor("one", undefined, "Cara"));
  expect((await issue("two")).metadata.teammate).toBe(teammateFor("two", undefined, "Bob"));
  expect(JSON.stringify(await store.closesOf(one.short_id))).toContain(url);
  expect((await store.closesOf((await issue("two")).short_id))[0].payload.evidence).toEqual([{ type: "external", account: "Infinitary task INF-two" }]);
  expect((await issue("parent")).status).toBe("closed");
});

mirrorTest("reviews failures, missing results and refused closes once, and closes deliberate drops", async () => {
  task("verify");
  task("stale");
  task("manual");
  task("orphan", { children: { total: 1 } });
  task("purged", { parentId: "orphan" });
  task("plan", { children: { total: 1 }, status: "done", outcome: "Plan delivered" });
  task("carried", { status: "done", closedReason: "superseded", outcome: "Partial work" });
  task("mate", { firstmate: "handed", status: "done", closedReason: "finished", closing: { note: "Published report" } });
  task("empty", { status: "done", closedReason: "finished", closing: { note: "No delivery facts" } });
  task("failed", { parentId: "plan", status: "dropped", closedReason: "failed" });
  task("drop", { status: "dropped", closedReason: "superseded", replacedBy: "INF-new" });
  task("facts", { status: "done", closing: { facts: [{ text: "Checked export output" }] } });
  board();
  await mirror();
  // Infinitary sees a leaf, but its open Kata-only child prevents closure.
  await store.issue("Pending verification", { parent: (await issue("verify")).uid });
  await store.text(["meta", "set", (await issue("manual")).uid, "teammate", "human"]);
  Object.assign(tasks.manual, { absent: true, status: "done", assignee: "Alice", outcome: "Delivered manually" });
  delete tasks.purged;
  Object.assign(tasks.orphan, { status: "done", outcome: "All parts delivered" });
  Object.assign(tasks.stale, { absent: true, status: "done", assignee: "Bob", outcome: "Off board" });
  Object.assign(tasks.verify, { status: "done", outcome: "Ready for confirmation" });
  board();
  await mirror();
  await mirror();
  for (const id of ["failed", "empty", "verify", "facts", "plan", "carried", "orphan"]) {
    const row = await issue(id);
    expect(row.status).toBe("open");
    expect(row.labels).toContain("needs-review");
    expect(await store.commentsOf(row.uid)).toHaveLength(1);
  }
  expect((await issue("drop")).closed_reason).toBe("wontfix");
  expect((await issue("mate")).status).toBe("closed");
  const manual = await issue("manual");
  expect(manual.status).toBe("closed");
  expect(manual.metadata.teammate).toBe("human");
  const stale = await issue("stale");
  expect(stale.status).toBe("closed");
  expect(stale.metadata.teammate).toBe(teammateFor("stale", undefined, "Bob"));
});

mirrorTest("uses the bound workspace, default with label, or project name", async () => {
  process.env.KATA_DEFAULT_PROJECT = "v2test";
  task("default", { projectId: "s" });
  task("bound");
  task("reserved", { projectId: "r", status: "done", outcome: "Delivered report" });
  board();
  await mirror();
  expect((await issue("bound")).labels).toEqual(["infinitary"]);
  expect((await issue("default")).labels).toContain("project-v2other");
  expect((await issue("reserved")).status).toBe("closed");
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
  expect((await issue("bound")).title).toBe("Renamed");
  expect((await issue("named")).qualified_id).toStartWith("v2other#");
});

mirrorTest("a dropped parent waits without review for a kept running part", async () => {
  task("parent", { status: "dropped", closedReason: "superseded", children: { total: 1 } });
  task("part", { parentId: "parent", status: "active", assignee: "Alice" });
  board();
  await mirror();
  const parent = await issue("parent");
  expect(parent.status).toBe("open");
  expect(parent.labels).not.toContain("needs-review");
  Object.assign(tasks.part, { status: "done", outcome: "Delivered the kept part" });
  board();
  await mirror();
  expect((await issue("part")).status).toBe("closed");
  expect((await issue("parent")).status).toBe("closed");
});

mirrorTest("Node bundle retries an outage and reads a burst of pushes once", async () => {
  task("node");
  board();
  const preload = path.join(store.scratch, "retry.mjs");
  const log = file + ".log";
  writeFileSync(log, "");
  writeFileSync(preload, `import timers from "node:timers/promises";
import { appendFileSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
let retries = 0;
timers.setTimeout = async ms => {
  appendFileSync(${JSON.stringify(log)}, "pause " + ms + "\\n");
  if (ms === ${LIMITS.retryMs} && ++retries === 4) process.exit(0);
};
syncBuiltinESMExports();`);
  const command = ["node", "--import", preload, "plugins/infinitary/mirror.mjs"];
  const help = Bun.spawnSync([...command, "--help"], { env: { ...process.env } });
  expect(await list()).toHaveLength(0);
  expect(readFileSync(log, "utf8")).toBe("");
  expect(help.exitCode).not.toBe(0);
  expect(help.stderr.toString()).toBe("The mirror takes no options. See docs/reference/infinitary.md.\n");
  const child = Bun.spawn(command, { env: { ...process.env }, stderr: "pipe", stdout: "ignore" });
  try {
    const errors = await new Response(child.stderr).text();
    // An outage that does not change is printed once, though each retry takes its cursor again.
    expect(errors.match(/app closed/g)).toHaveLength(1);
    expect(errors.match(/board unavailable/g)).toHaveLength(1);
    expect(errors).toContain("fixture complete");
    expect((await issue("node")).status).toBe("closed");
    // The cursor is read without waiting. A returned watch, a reload's too, starts its pass at once from a fresh cursor, so
    // the changes past its first 100 need no pass of their own.
    const retry = "pause " + LIMITS.retryMs, gather = "pause " + LIMITS.resubscribeMs;
    const cursor = "watch --only tasks --for 0 --json", wait = (after: number) => `watch --only tasks --after ${after} --for 50 --json`;
    const failed = [cursor, "board", retry], passed = (after: number) => [cursor, "board", gather, wait(after)];
    expect(readFileSync(log, "utf8").trim().split("\n")).toEqual([cursor, retry, ...failed, ...failed, ...passed(0), ...passed(101), ...passed(7), retry]);
  } finally {
    child.kill();
    await child.exited;
  }
});

mirrorTest("board links replace hand links between tasks and preserve unrelated and absent blockers", async () => {
  for (const id of ["manual", "gone", "wait"]) task(id);
  task("original", { children: { total: 1 } });
  task("part", { parentId: "original" });
  const link = (fromId: string) => ({ type: "blocks", fromId, toId: "part" });
  board([link("gone")]);
  await mirror();
  const part = await issue("part");
  const manual = await issue("manual");
  const own = await store.issue("Independent work");
  await store.text(["edit", part.uid, "--parent", manual.uid, "--blocked-by", manual.uid, "--blocked-by", own]);
  tasks.gone.absent = true;
  board([link("wait")]);
  await mirror();
  const row = await issue("part");
  expect(row.parent.short_id).toBe((await issue("original")).short_id);
  const kept = [own, (await issue("gone")).short_id];
  expect(row.blocked_by.map((b: any) => b.short_id).sort()).toEqual([...kept, (await issue("wait")).short_id].sort());
  const gone = await issue("gone");
  await store.text(["edit", part.uid, "--parent", gone.uid]);
  await mirror();
  expect((await issue("part")).parent.short_id).toBe(gone.short_id);
  await store.text(["edit", part.uid, "--parent", (await issue("original")).uid]);
  tasks.part.parentId = null;
  // The part is detached in the pass that fails to read it, so it no longer holds its former parent.
  Object.assign(tasks.original, { children: { total: 0 }, status: "done", outcome: "Delivered alone" });
  Object.assign(tasks.part, { status: "done", unreadable: true });
  board();
  await mirror();
  const updated = await issue("part");
  expect(updated.parent).toBeFalsy();
  expect((await issue("original")).status).toBe("closed");
  expect(updated.blocked_by.map((b: any) => b.short_id).sort()).toEqual(kept.sort());
  task("concurrent");
  board();
  await Promise.all([mirror(), mirror()]);
  await issue("concurrent");
});

mirrorTest("a refused parent cycle leaves unrelated work free to claim and close", async () => {
  task("top");
  task("bottom");
  board();
  await mirror();
  const own = await store.issue("Intermediate issue", { parent: (await issue("top")).uid });
  await store.text(["edit", (await issue("bottom")).uid, "--parent", own]);
  tasks.bottom.children.total = 1;
  tasks.top.parentId = "bottom";
  task("other", { assignee: "Alice", status: "done", outcome: "Report delivered" });
  board();
  await mirror();
  const other = await issue("other");
  expect(other.metadata.teammate).toBe(teammateFor("other", undefined, "Alice"));
  expect(other.status).toBe("closed");
});

mirrorTest("a refused link after reversing a parent and child keeps the new parent open, unless the child is then deleted", async () => {
  const a = task("a", { children: { total: 1 } });
  const b = task("b", { parentId: "a" });
  const c = task("c", { children: { total: 1 } });
  const d = task("d", { parentId: "c" });
  board();
  await mirror();
  expect((await issue("b")).parent.short_id).toBe((await issue("a")).short_id);

  for (const [child, parent] of [[a, b], [c, d]]) {
    Object.assign(child!, { children: { total: 0 }, parentId: parent!.id, status: "dropped", closedReason: "failed" });
    Object.assign(parent!, { children: { total: 1 }, parentId: null, status: "done", outcome: "Report delivered" });
  }
  // c is deleted after the board read, so its refused link holds d no longer.
  board([], { c: null });
  await mirror();
  expect((await issue("a")).labels).toContain("needs-review");
  expect((await issue("b")).status).toBe("open");
  expect((await issue("d")).status).toBe("closed");
  delete tasks.c;
  board();

  await mirror();
  const parent = await issue("b");
  expect((await issue("a")).parent.short_id).toBe(parent.short_id);
  expect(parent.status).toBe("open");
  expect(parent.labels).toContain("needs-review");
});

mirrorTest("a failed child detail read defers both finished ancestors without review", async () => {
  // The issue list is newest first, so creating the leaf first puts each parent ahead of its child.
  task("leaf", { parentId: "middle" });
  task("middle", { parentId: "root", children: { total: 1 } });
  task("aside", { parentId: "root" });
  task("root", { children: { total: 2 } });
  board();
  await mirror();
  expect((await issue("leaf")).parent.short_id).toBe((await issue("middle")).short_id);
  // A child you moved under an issue of your own holds nothing, though it is never read.
  await store.text(["edit", (await issue("aside")).uid, "--parent", await store.issue("My own issue")]);

  for (const row of Object.values(tasks)) Object.assign(row, { status: "done", outcome: "Delivered " + row.id });
  // The middle task's detail no longer names the parent its issue is under: it moved after the board was read, or, once
  // off the board, a person moved its issue there.
  const moved = { middle: { parentId: null } };
  tasks.aside.unreadable = true;
  // On the board and then off it, where only the issues still link them.
  for (const absent of [false, true]) {
    Object.assign(tasks.leaf, { absent, unreadable: true });
    tasks.middle.absent = absent;
    board([], moved);
    await mirror();
    for (const id of ["middle", "root"]) {
      const row = await issue(id);
      expect(row.status).toBe("open");
      expect(row.labels ?? []).not.toContain("needs-review");
    }
  }

  tasks.leaf.unreadable = false;
  board([], moved);
  await mirror();
  for (const id of ["leaf", "middle", "root"]) expect((await issue(id)).status).toBe("closed");
});

mirrorTest("a parent that only the detail reads name closes after its child and waits with it", async () => {
  const chain = ["twig", "branch", "trunk", "knot", "stem"];
  // Created in this order, the newest-first issue list has each parent ahead of its child.
  task("twig", { parentId: "branch" });
  task("branch", { children: { total: 1 } });
  task("trunk", { children: { total: 1 } });
  task("knot", { parentId: "stem" });
  task("stem", { children: { total: 1 } });
  board();
  await mirror();
  // Moved while the mirror was stopped, then finished and gone from the board: Kata never had this link.
  for (const id of chain) Object.assign(tasks[id], { absent: true, status: "done", outcome: "Delivered " + id });
  tasks.branch.parentId = "trunk";
  // Reversed since: Kata still holds the knot under the stem, so the knot closes first.
  Object.assign(tasks.knot, { parentId: null });
  tasks.stem.parentId = "knot";
  // The child's own read names its parent; when that read fails, only the parent's read names the child.
  for (const unreadable of ["twig", "branch"]) {
    tasks[unreadable].unreadable = true;
    board();
    await mirror();
    for (const id of ["branch", "trunk"]) expect((await issue(id)).status).toBe("open");
    tasks[unreadable].unreadable = false;
  }
  const lines = spyOn(console, "log");
  try {
    board();
    await mirror();
    const closed = lines.mock.calls.filter(call => call[0] === "Closed").map(call => call[1]);
    // The twig closed while the branch was unreadable.
    expect(closed.filter(key => chain.includes(String(key).slice(4)))).toEqual(["INF-branch", "INF-trunk"]);
  } finally {
    lines.mockRestore();
  }
  for (const id of chain) {
    expect((await issue(id)).status).toBe("closed");
    expect((await issue(id)).labels).not.toContain("needs-review");
  }
});

mirrorTest("another actor's task stays open for review", async () => {
  task("owned", { status: "done", outcome: "Changes delivered" });
  await store.issue("Already assigned", { owner: "actor-b", meta: ["infinitary.task=owned"] });
  board();
  await mirror();
  const row = await issue("owned");
  expect(row.status).toBe("open");
  expect(row.labels).toContain("needs-review");
});

mirrorTest("a missing child issue defers the parent until the next pass", async () => {
  task("deferred", { children: { total: 1 }, status: "done", outcome: "All parts delivered" });
  task("child", { parentId: "deferred", unreadable: true, status: "done", outcome: "Part delivered" });
  board();
  await mirror();
  expect((await issue("deferred")).status).toBe("open");
  tasks.child.unreadable = false;
  board();
  await mirror();
  expect((await issue("deferred")).status).toBe("closed");
});

mirrorTest("reports a task's failed read when it appears, changes or returns", async () => {
  task("flaky");
  task("stuck");
  task("blink", { unreadable: true });
  board();
  await mirror();
  // Its link to itself is refused, and then its read fails: two reasons in one pass.
  Object.assign(tasks.stuck, { status: "done", unreadable: true });
  const errors = spyOn(console, "error");
  try {
    for (const unreadable of [true, true, "detail unavailable", false, true]) {
      Object.assign(tasks.flaky, { absent: true, unreadable });
      tasks.blink.absent = unreadable === false;
      board([{ type: "blocks", fromId: "stuck", toId: "stuck" }]);
      await mirror();
    }
    const busy = "flaky error: Infinitary is still answering an earlier command; run this again code: BUSY";
    // Issues the earlier tests left behind name deleted tasks, and are reported too.
    const lines = errors.mock.calls.map(call => call.join(" ")).filter(line => line.startsWith("flaky "));
    expect(lines).toEqual([busy, "flaky error: detail unavailable code: BUSY", busy]);
    expect(errors.mock.calls.filter(call => /^(INF-)?stuck /.test(call.join(" ")))).toHaveLength(2);
    // Once for its return: it failed the same way before it left the board.
    expect(errors.mock.calls.filter(call => call.join(" ").startsWith("INF-blink "))).toHaveLength(1);
  } finally {
    errors.mockRestore();
  }
}, 30_000);

mirrorTest("replaces # in a project name", async () => {
  delete process.env.KATA_DEFAULT_PROJECT;
  task("hash", { projectId: "hash" });
  board();
  await mirror();
  expect((await issue("hash")).qualified_id).toStartWith("v2-shop#");
});

mirrorTest("a throttled child defers the parent without review, and a returning failure is still reported", async () => {
  await store.text(["daemon", "stop"]);
  writeFileSync(path.join(store.home, "config.toml"), "[close.throttle]\nenabled = true\nwindow = \"1h\"\n");
  await store.text(["daemon", "start"]);
  task("batch", { children: { total: 4 }, status: "done", outcome: "All parts delivered" });
  for (let i = 0; i < 4; i++) task("child" + i, { parentId: "batch", status: "done", outcome: "Delivered part " + i });
  task("late");
  board();
  await expectRejection(mirror(), /throttle/i);
  const parent = await issue("batch");
  expect(parent.status).toBe("open");
  for (const id of Object.keys(tasks)) expect((await issue(id)).labels).not.toContain("needs-review");

  // The throttle cuts each of these passes short. One task also fails its creation, leaves the board and returns.
  task("lost", { unreadable: true });
  const errors = spyOn(console, "error");
  try {
    for (const unreadable of [true, "detail unavailable", true, false, true]) {
      Object.assign(tasks.late, { absent: true, unreadable });
      tasks.lost.absent = unreadable === false;
      board();
      await expectRejection(mirror(), /throttle/i);
    }
    const busy = "late error: Infinitary is still answering an earlier command; run this again code: BUSY";
    const lines = errors.mock.calls.map(call => call.join(" ")).filter(line => line.startsWith("late "));
    expect(lines).toEqual([busy, "late error: detail unavailable code: BUSY", busy, busy]);
    expect(errors.mock.calls.filter(call => call.join(" ").startsWith("INF-lost "))).toHaveLength(2);
  } finally {
    errors.mockRestore();
  }
}, 30_000);

mirrorTest("copies the whole long goal", async () => {
  // With argv and the environment this exceeds macOS ARG_MAX, but the request still fits Kata's 1 MiB.
  const goal = "g".repeat(1_045_000);
  task("goal", { goal });
  board();
  await mirror();
  expect((await issue("goal")).body === goal).toBe(true);
});

mirrorTest("cuts a long outcome visibly and retains evidence", async () => {
  task("result", { status: "done", outcome: "abc".repeat(400_000) });
  board();
  await mirror();
  const result = await issue("result");
  expect(result.status).toBe("closed");
  const [close] = await store.closesOf(result.short_id);
  expect(close.payload.message).toContain("(cut at ");
  expect(close.payload.evidence).toEqual([{ type: "external", account: "Infinitary task INF-result" }]);
});

mirrorTest("a failed close read holds ancestors once and lets unrelated work close", async () => {
  task("other");
  task("root");
  task("middle", { parentId: "root" });
  task("leaf", { parentId: "middle" });
  board();
  await mirror();
  const leaf = await issue("leaf");
  const bin = path.join(store.scratch, "kata");
  writeFileSync(bin, `#!/bin/sh
if [ "$1" = show ] && [ "$2" = "${leaf.qualified_id}" ]; then
  echo "cannot read leaf" >&2
  exit 1
fi
exec "${store.binary}" "$@"
`, { mode: 0o755 });
  process.env.PATH = store.scratch + path.delimiter + process.env.PATH;
  for (const t of Object.values(tasks)) Object.assign(t, { status: "done", outcome: "Delivered " + t.id });
  board();
  const errors = spyOn(console, "error");
  try {
    await mirror();
    await mirror();
    expect(errors.mock.calls.filter(call => call.join(" ").includes("cannot read leaf"))).toHaveLength(1);
  } finally {
    errors.mockRestore();
  }
  expect((await issue("other")).status).toBe("closed");
  for (const id of ["middle", "root"]) {
    const parent = await issue(id);
    expect(parent.status).toBe("open");
    expect(parent.labels).not.toContain("needs-review");
  }
});

for (const reversed of [true, false]) {
  mirrorTest(reversed ? "a reversed link keeps the outer parent waiting" : "the child alone names the new parent", async () => {
    if (reversed) task("upper");
    task("lower", { parentId: reversed ? "upper" : null });
    task("outer");
    board();
    await mirror();
    for (const t of Object.values(tasks)) Object.assign(t, { absent: true, status: "done", outcome: "Delivered " + t.id });
    if (reversed) tasks.upper.parentId = "lower";
    tasks.lower.parentId = "outer";
    if (!reversed) tasks.outer.parts = [];
    board();
    const lines = spyOn(console, "log");
    try {
      await mirror();
      const closed = lines.mock.calls.filter(call => call[0] === "Closed").map(call => call[1]);
      expect(closed[0]).toBe("INF-lower");
      expect(closed).toContain("INF-outer");
      if (reversed) expect(closed).toContain("INF-upper");
    } finally {
      lines.mockRestore();
    }
  });
}
