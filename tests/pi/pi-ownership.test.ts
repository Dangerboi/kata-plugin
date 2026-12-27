import { expect, test } from "bun:test";
import { piFixture } from "./pi-fixture";
import { callOf } from "../support/kata-calls";

// The pi todo tool's block, unblock and start ops and the /todo start command: they refuse a task another actor or teammate owns, and they leave attention
// alone at every point a handoff can race them.

const ACTOR = "pi-builder";
const { kata, show, host: piHost, issue: makeIssue, unique, message, issueOf } = piFixture();
const issue = (meta: string[] = [], parent?: string) => makeIssue(`Pi ownership regression ${unique()}`, { meta, parent });
async function set(ref: string, key: string, value: string) { await kata(["meta", "set", ref, key, value, "--json"]); }
async function claim(ref: string, actor = ACTOR) { await kata(["claim", ref, "--as", actor, "--json"]); }

type Before = (args: string[]) => Promise<any>;
async function host(parent: string, before?: Before) {
  const calls: string[][] = [];
  const app = await piHost({
    async before(args: string[]) {
      // Race hooks target short refs; execution still uses the pinned refs.
      const comparable = args.map(a => a.startsWith("pitest#") ? a.slice(7) : a);
      calls.push(comparable);
      return before?.(comparable);
    },
  });
  return {
    calls, call: app.call, command: app.command,
    get texts() { return [...app.messages.map(args => String(args[0]?.content)), ...app.notices.map(args => String(args[0]))]; },
    async begin() {
      await claim(parent);
      process.env.KATA_REF = parent;
      await app.event("session_start", { reason: "startup" });
      await app.call({ op: "view" });
    },
  };
}

// Removing the ownership gate or swallowing claim failures must fail these.
for (const op of ["block", "unblock"]) {
  for (const foreign of ["actor", "teammate"]) {
    test(`${op} leaves ${foreign}-owned attention unchanged`, async () => {
      const parent = await issue();
      const ref = await issue(["todo.phase=Tasks", `todo.status=${op === "unblock" ? "blocked" : "pending"}`, "work.attention=needs-human", "work.attention_msg=foreign worker note"], parent);
      await claim(ref, foreign === "actor" ? "actor-b" : ACTOR);
      if (foreign === "teammate") await set(ref, "teammate", "worker-b");
      const app = await host(parent);
      await app.begin();
      const result = await app.call({ op, task: ref, reason: "waiting on a service" });
      expect(result.isError).toBe(true);
      expect(result.content[0].text).toMatch(/own|teammate/i);
      expect((await issueOf(ref)).metadata["work.attention"]).toBe("needs-human");
      expect((await issueOf(ref)).metadata["work.attention_msg"]).toBe("foreign worker note");
      expect(app.calls.filter(args => callOf(args).verb === "meta" && callOf(args).key?.startsWith("work."))).toEqual([]);
    });
  }
}
test("owned tasks can start, block, and unblock using guarded attention writes", async () => {
  const parent = await issue();
  const ref = await issue(["todo.phase=Tasks", "todo.status=pending"], parent);
  const app = await host(parent);
  await app.begin();
  expect((await app.call({ op: "start", task: ref })).isError).toBeUndefined();
  expect((await issueOf(ref)).owner).toBe(ACTOR);
  expect((await app.call({ op: "block", task: ref, reason: "waiting for review" })).isError).toBeUndefined();
  expect((await issueOf(ref)).metadata["work.attention"]).toBe("stuck");
  expect((await app.call({ op: "unblock", task: ref })).isError).toBeUndefined();
  const final = await issueOf(ref);
  expect(final.metadata["work.attention"]).toBe("ok");
  expect(final.metadata["work.attention_msg"]).toBeUndefined();
});
test("closed task block skips all work metadata writes", async () => {
  const parent = await issue();
  const ref = await issue(["todo.phase=Tasks", "todo.status=pending"], parent);
  await claim(ref);
  await kata(["close", ref, "--done", "--message", message, "--evidence", "test:ownership harness", "--json"]);
  const app = await host(parent);
  await app.begin();
  const result = await app.call({ op: "block", task: ref, reason: "too late" });
  expect(result.isError).toBe(true);
  expect((await issueOf(ref)).status).toBe("closed");
  expect((await issueOf(ref)).metadata["work.attention"]).toBeUndefined();
});
for (const op of ["block", "unblock"]) {
  test(`${op} preserves a changed decision before the conditional attention write`, async () => {
    const parent = await issue();
    const status = op === "unblock" ? "blocked" : "pending";
    const ref = await issue(["todo.phase=Tasks", `todo.status=${status}`], parent);
    await claim(ref);
    let raced = false;
    const app = await host(parent, async args => {
      if (!raced && callOf(args).verb === "meta" && callOf(args).ref === ref) {
        raced = true;
        await set(ref, "work.attention", "stuck");
        await set(ref, "work.attention_msg", "new task blocker before conditional write");
      }
    });
    await app.begin();
    expect((await app.call({ op, task: ref, reason: "replace the blocker" })).isError).toBe(true);
    expect(raced).toBe(true);
    const final = await issueOf(ref);
    expect(final.metadata["work.attention"]).toBe("stuck");
    expect(final.metadata["work.attention_msg"]).toBe("new task blocker before conditional write");
    expect(final.metadata["todo.status"]).toBe(status);
  });
}
test("an attention message race cannot be cleared during unblock", async () => {
  const parent = await issue();
  const ref = await issue(["todo.phase=Tasks", "todo.status=blocked", "work.attention=stuck", "work.attention_msg=old blocker"], parent);
  await claim(ref);
  let raced = false;
  const app = await host(parent, async args => {
    if (!raced && callOf(args).verb === "meta" && callOf(args).action === "unset" && callOf(args).key === "work.attention_msg") {
      raced = true;
      await set(ref, "work.attention_msg", "new blocker from another writer");
    }
  });
  await app.begin();
  const result = await app.call({ op: "unblock", task: ref });
  expect(result.isError).toBe(true);
  expect(raced).toBe(true);
  expect((await issueOf(ref)).metadata["work.attention_msg"]).toBe("new blocker from another writer");
});
test("slash command start reports ownership failure without attention writes", async () => {
  const parent = await issue();
  const ref = await issue(["todo.phase=Tasks", "todo.status=pending", "work.attention=stuck"], parent);
  await claim(ref, "actor-b");
  const app = await host(parent);
  await app.begin();
  await app.command(`start ${ref}`);
  expect(app.texts.some(text => /not owned|belongs to teammate/.test(text))).toBe(true);
  expect((await issueOf(ref)).metadata["work.attention"]).toBe("stuck");
});

test("a /todo command is refused on another pi lead's task; /todo takeover takes it over", async () => {
  const lead = async () => { const app = await piHost(); await app.event("session_start", { reason: "startup" }); return app; };
  const a = await lead();
  const parent = await a.init(["Commanded pi task"]);
  await a.call({ op: "start", task: "Commanded pi task" });
  process.env.KATA_REF = parent;
  const b = await lead();
  const ref = (await show(parent)).children[0].qualified_id as string;
  // A refused /todo answers the person through notify.
  const told = () => String(b.notices.at(-1)[0]);
  await b.command("done Commanded pi task");
  expect(told()).toContain(`held by another session (${a.sid})`);
  expect((await show(ref)).issue.status).toBe("open");
  await b.command("takeover Commanded pi task");
  const taken = await show(ref);
  expect(taken.issue.metadata["todo.session"]).toBe(b.sid);
  expect(taken.comments.some((c: { body: string }) => c.body.startsWith(`Taken over by session ${b.sid}`))).toBe(true);
  await b.command("done Commanded pi task");
  expect((await show(ref)).issue.status).toBe("closed");
});
