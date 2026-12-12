import { expect, test } from "bun:test";
import { EVIDENCE, eventually, MESSAGE, realKata, unique } from "../support/kata-fixture";
import { ompHost } from "./omp-host";
import type { TodoStatus } from "./omp-native-todo";
import { parentEntry, snapshotEntry } from "../../core/saved-state";

// Who holds a plan task when several lead sessions of one user share a plan parent, on omp's native todo. Two leads have the same
// actor and the same empty teammate (no KATA_TEAMMATE): only the session marker tells them apart. A session marks the tasks its
// native list starts (the first pending task starts with an init), the backend refuses a todo call on a task another session holds,
// and only the user's `/todo takeover <task>` moves it. The rules are tested in tests/core/session-owner.test.ts; these tests are the omp wiring: the backend's
// refusal and `/todo takeover` wording, the saved snapshot a resume reads and the session events that switch and fork.
const store = realKata({ prefix: "session-owner", author: "actor-a", project: "omptest", adopt: true });
const { cwd, run, kata, show } = store;
const issue = (parent?: string) => store.issue(`Session owner ${unique()}`, { parent });
const meta = async (ref: string) => (await show(ref)).issue.metadata ?? {};
const title = (label: string) => `${label} ${unique()}`;
const task = (parent: string, content: string, status: "pending" | "in_progress" = "pending", extra: string[] = []) =>
  store.issue(content, { parent, meta: ["todo.phase=Tasks", `todo.status=${status}`, ...extra] });
// The agent's own `kata close` in its shell: the backend lets a native done through once Kata has the close.
const closeTask = (ref: string) => kata(["close", ref, "--done", "--message", MESSAGE, ...EVIDENCE.flatMap(e => ["--evidence", e]), "--json"]);

function heldBy(result: { isError?: boolean; content: { text: string }[] }, session: string) {
  expect(result.isError).toBe(true);
  expect(result.content[0].text).toContain(`another session (${session})`);
  expect(result.content[0].text).toContain("ask the user");
  expect(result.content[0].text).toContain("/todo takeover");
}
function ownTask(result: { isError?: boolean; content: { text: string }[] }) {
  expect(result.isError).toBe(true);
  expect(result.content[0].text).toContain("Close it first");
  expect(result.content[0].text).not.toContain("held by session");
}

function lead(sid: string, parent: string, header?: unknown) {
  const app = ompHost({ run: args => run(args), cwd, sid, agent: { kind: "main", id: `main-${sid}` }, header,
    entries: [{ type: "custom", customType: parentEntry("omp"), data: { parent } }] });
  return {
    app,
    entries: app.entries,
    async begin(...titles: string[]) { await app.event("session_start"); if (titles.length) expect((await app.call({ op: "init", items: titles })).isError).toBeUndefined(); },
    async seed(...items: [string, TodoStatus][]) { await app.event("session_start"); await app.edit([{ name: "Tasks", tasks: items.map(([content, status]) => ({ content, status })) }]); },
    call: (params: any) => app.call(params),
    async done(ref: string, content: string) { await closeTask(ref); return app.call({ op: "done", task: content }); },
    command: async (text: string) => { await app.event("input", { text, source: "interactive" }); return app.notices.at(-1)?.[0] as string; },
    shutdown: () => app.event("session_shutdown"),
    // The same process switches to another session (omp /new or /resume), or to a fork of this one (`header`);
    // `branch` replaces the session entries the new session sees (a fork of history from before the plan).
    switchTo: (next: string, header?: unknown, branch?: unknown[]) => {
      const sm = app.ctx.sessionManager;
      return app.event("session_switch", {}, { ...app.ctx,
        sessionManager: { getSessionFile: () => sm.getSessionFile(), getEntries: () => sm.getEntries(), getSessionId: () => next, getHeader: () => header, getBranch: () => branch ?? sm.getBranch() } });
    },
  };
}

test("a task one lead started is refused to another lead of the same actor and teammate", async () => {
  const parent = await issue();
  const name = title("Held task"), ref = await task(parent, name);
  const a = lead("session-a", parent), b = lead("session-b", parent);
  await a.begin(name);
  expect((await meta(ref))["todo.session"]).toBe("session-a");
  await b.seed([name, "pending"]);
  for (const params of [{ op: "start", task: name }, { op: "done", task: name }, { op: "drop", task: name }, { op: "rm", task: name }]) heldBy(await b.call(params), "session-a");
  const after = await show(ref);
  expect(after.issue.status).toBe("open");
  expect(after.issue.metadata["todo.status"]).toBe("in_progress");
  expect(after.issue.metadata["todo.session"]).toBe("session-a");
  // The first session keeps working its task.
  expect((await a.done(ref, name)).isError).toBeUndefined();
  expect((await show(ref)).issue.status).toBe("closed");
});

test("an init that leaves out a task another lead started is refused in omp's words for the takeover", async () => {
  const parent = await issue();
  const name = title("Kept task"), ref = await task(parent, name);
  const a = lead("session-a", parent), b = lead("session-b", parent);
  await a.begin(name);
  await b.seed([name, "pending"]);
  const refused = await b.call({ op: "init", items: ["A different plan"] });
  expect(refused.isError).toBe(true);
  expect(refused.content[0].text).toContain(`another session (session-a)`);
  expect(refused.content[0].text).toContain("ask the user to run /todo takeover");
  expect((await show(ref)).issue.metadata["todo.session"]).toBe("session-a");
});

test("/todo takeover moves the task to the new session and records both sessions on the issue", async () => {
  const parent = await issue();
  const name = title("Taken task"), ref = await task(parent, name);
  const a = lead("session-a", parent), b = lead("session-b", parent);
  await a.begin(name);
  await b.seed([name, "pending"]);
  await b.command(`/todo takeover ${name}`);
  const after = await show(ref);
  expect(after.issue.metadata["todo.session"]).toBe("session-b");
  expect(after.issue.metadata["todo.status"]).toBe("in_progress");
  expect((after.comments ?? []).map((c: { body: string }) => c.body)).toContain("Taken over by session session-b from session session-a, which started it.");
  // Now the first session is the other one.
  heldBy(await a.call({ op: "done", task: name }), "session-b");
  // The taker works the task on: its own done wants the Kata close, then goes through.
  ownTask(await b.call({ op: "done", task: name }));
  expect((await b.done(ref, name)).isError).toBeUndefined();
  expect((await show(ref)).issue.status).toBe("closed");
});

test("a resumed session keeps its fork lineage from the snapshot", async () => {
  const parent = await issue();
  const name = title("Lineage task"), ref = await task(parent, name);
  const a = lead("session-a", parent);
  await a.begin(name);
  const fork = lead("session-f", parent, { parentSession: "session-a" });
  await fork.seed([name, "in_progress"]);
  const snapshot = fork.entries.findLast(e => e.customType === snapshotEntry("omp"))?.data;
  expect(snapshot.ownSessions).toEqual(["session-f", "session-a"]);
  // Resumed with the same branch but no fork header: the saved sessions still include the source.
  const resumed = ompHost({ run: args => run(args), cwd, sid: "session-f", agent: { kind: "main", id: "main-session-f" }, entries: [...fork.entries] });
  await resumed.event("session_start");
  await resumed.edit([{ name: "Tasks", tasks: [{ content: name, status: "in_progress" }] }]);
  ownTask(await resumed.call({ op: "done", task: name }));
  await closeTask(ref);
  expect((await resumed.call({ op: "done", task: name })).isError).toBeUndefined();
});

test("a switch to a fork of the session hands it the tasks the source held, and the fork's end releases them", async () => {
  const parent = await issue();
  const name = title("Forked task"), ref = await task(parent, name);
  const a = lead("session-a", parent);
  await a.begin(name);
  await a.switchTo("session-a-fork", { parentSession: "session-a" });
  await eventually(async () => (await meta(ref))["todo.session"], "session-a-fork");
  await a.shutdown();
  expect((await meta(ref))["todo.session"]).toBeUndefined();
});

test("a lead's start marks the task with its session when a sub identity's session start reaches its handlers mid-call", async () => {
  const parent = await issue();
  const name = title("Midcall task"), ref = await task(parent, name);
  let midCall: (() => void) | undefined;
  const app = ompHost({ run: args => run(args), cwd, sid: "session-midcall", agent: { kind: "main", id: "main-session-midcall" },
    entries: [{ type: "custom", customType: parentEntry("omp"), data: { parent } }],
    before: () => { midCall?.(); midCall = undefined; } });
  await app.event("session_start");
  await app.edit([{ name: "Tasks", tasks: [{ content: name, status: "pending" }] }]);
  // A sub identity of the session (omp's advisor) starts while the lead's call waits for Kata.
  let started: Promise<unknown> | undefined;
  midCall = () => { started = app.event("session_start", {}, { ...app.ctx, agent: { kind: "sub", id: "Advisor" } }); };
  expect((await app.call({ op: "start", task: name })).isError).toBeUndefined();
  expect(started).toBeInstanceOf(Promise);
  await started;
  expect((await meta(ref))["todo.session"]).toBe("session-midcall");
});
