import { expect, test } from "bun:test";
import { EVIDENCE, MESSAGE, realKata, unique } from "../support/kata-fixture";
import { ompHost } from "./omp-host";
import type { TodoStatus } from "./omp-native-todo";
import { parentEntry } from "../../core/saved-state";
import { sessionParentKeys } from "../../core/model";

// Somebody else's item on omp's native todo, whose list is mirrored: what the list may say of it, and what reaches Kata.
const store = realKata({ prefix: "other-owner", author: "actor-a", project: "omptest", adopt: true });
const { cwd, run, kata, show } = store;
const issue = (parent?: string) => store.issue(`Other owner ${unique()}`, { parent });
const issueOf = async (ref: string) => (await show(ref)).issue;
const title = (label: string) => `${label} ${unique()}`;
const task = (parent: string, content: string) => store.issue(content, { parent, meta: ["todo.phase=Tasks", "todo.status=pending"] });
const giveTo = (ref: string, actor: string) => kata(["claim", ref, "--as", actor, "--force", "--json"]);
const closeTask = (ref: string) => kata(["close", ref, "--done", "--message", MESSAGE, ...EVIDENCE.flatMap(e => ["--evidence", e]), "--json"]);
const list = (...items: [string, TodoStatus][]) => [{ name: "Tasks", tasks: items.map(([content, status]) => ({ content, status })) }];

function lead(sid: string, parent: string) {
  return ompHost({ run: args => run(args), cwd, sid, agent: { kind: "main", id: `main-${sid}` },
    entries: [{ type: "custom", customType: parentEntry("omp"), data: { parent } }] });
}
// A lead whose list holds `theirs`, given to another actor afterwards, and `mine`.
async function given(sid: string) {
  const parent = await issue();
  const theirs = title("Bob's"), mine = title("Mine");
  const ref = await task(parent, theirs), own = await task(parent, mine);
  const app = lead(sid, parent);
  await app.event("session_start");
  await app.edit(list([theirs, "pending"], [mine, "pending"]));
  await giveTo(ref, "bob");
  return { app, parent, theirs, mine, ref, own };
}

test("another actor's item does not keep a different one from starting", async () => {
  const { app, theirs, mine, ref, own } = await given("start-other");
  const before = await issueOf(ref);
  await app.edit(list([theirs, "pending"], [mine, "in_progress"]));
  expect((await issueOf(own)).metadata["todo.status"]).toBe("in_progress");
  expect(await issueOf(ref)).toEqual(before);
});

test("a list may leave another actor's item out, by init or rm, and nothing is written to it", async () => {
  const { app, parent, mine, theirs, ref } = await given("leave-out");
  const before = await issueOf(ref);
  expect((await app.call({ op: "rm", task: theirs })).isError).toBeUndefined();
  expect((await app.call({ op: "init", items: [mine] })).isError).toBeUndefined();
  expect(await issueOf(ref)).toEqual(before);
  expect((await issueOf(parent)).status).toBe("open");
});

test("done and drop of another actor's item are refused naming the owner, without telling to close it", async () => {
  const { app, theirs, ref } = await given("refused");
  const before = await issueOf(ref);
  for (const op of ["done", "drop"]) {
    const refused = await app.call({ op, task: theirs });
    expect(refused.isError).toBe(true);
    expect(refused.content[0].text).toContain("owned by bob");
    expect(refused.content[0].text).not.toContain("kata close");
  }
  expect(await issueOf(ref)).toEqual(before);
});

test("a renamed phase moves the lead's items and leaves another actor's under the old name", async () => {
  const { app, theirs, mine, ref, own } = await given("renamed-phase");
  const before = await issueOf(ref);
  await app.edit([{ name: "Later", tasks: list([theirs, "pending"], [mine, "pending"])[0]!.tasks }]);
  expect((await issueOf(own)).metadata["todo.phase"]).toBe("Later");
  expect((await issueOf(ref)).metadata["todo.phase"]).toBe(before.metadata["todo.phase"]);
});

test("an item assigned back is an ordinary item again", async () => {
  const { app, theirs, ref } = await given("assigned-back");
  await giveTo(ref, "actor-a");
  const refused = await app.call({ op: "done", task: theirs });
  expect(refused.content[0].text).toContain("Close it first");
});

test("leaving out an item another session holds is refused, saying to keep it in the list first", async () => {
  const parent = await issue();
  const held = title("Held"), mine = title("Second session's");
  await task(parent, held);
  const a = lead("holder", parent), b = lead("other", parent);
  await a.event("session_start");
  await a.edit(list([held, "in_progress"]));
  await b.event("session_start");
  const refused = await b.call({ op: "init", items: [mine] });
  expect(refused.isError).toBe(true);
  expect(refused.content[0].text).toContain("Keep it in your list");
  expect((await b.call({ op: "init", items: [held, mine] })).isError).toBeUndefined();
});

test("a takeover's taker ends first and the last session to end closes the finished parent", async () => {
  const first = title("First's"), passed = title("Passed");
  // The parent here is the first session's automatic one, so no entry names one.
  const maker = ompHost({ run: args => run(args), cwd, sid: "shared-a", agent: { kind: "main", id: "main-shared-a" } });
  await maker.event("session_start");
  const parent = await maker.init([passed, first]);
  const b = lead("shared-b", parent);
  await b.event("session_start");
  await b.edit(list([passed, "pending"], [first, "pending"]));
  await b.event("input", { text: `/todo takeover ${passed}`, source: "interactive" });
  const refOf = async (content: string) => (await show(parent)).children.find((c: { title: string }) => c.title === content).qualified_id as string;
  expect((await issueOf(parent)).metadata[sessionParentKeys("omp").session]).toBe("shared-b");
  await closeTask(await refOf(passed));
  expect((await b.call({ op: "done", task: passed })).isError).toBeUndefined();
  await b.event("session_shutdown");
  expect((await issueOf(parent)).status).toBe("open");
  await closeTask(await refOf(first));
  expect((await maker.call({ op: "done", task: first })).isError).toBeUndefined();
  await maker.event("session_shutdown");
  expect((await issueOf(parent)).status).toBe("closed");
});

test("a completion listed while the item was somebody else's is applied once it is handed back", async () => {
  const { app, theirs, mine, ref } = await given("handed-back");
  await app.edit(list([theirs, "completed"], [mine, "in_progress"]));
  await giveTo(ref, "actor-a");
  // omp sends its list only when it changes.
  await app.edit(list([theirs, "completed"], [mine, "in_progress"], [title("Added later"), "pending"]));
  expect(JSON.stringify((await show(ref)).labels ?? [])).toContain("needs-review");
});

test("reopening a step somebody else finished is refused before the finished parent is reopened", async () => {
  const running = title("Listed running"), theirs = title("Theirs"), mine = title("Own");
  const app = ompHost({ run: args => run(args), cwd, sid: "reopen-theirs", agent: { kind: "main", id: "main-reopen-theirs" } });
  await app.event("session_start");
  const parent = await app.init([running, theirs, mine]);
  const refOf = async (content: string) => (await show(parent)).children.find((c: { title: string }) => c.title === content).qualified_id as string;
  const ref = await refOf(theirs);
  await giveTo(ref, "bob");
  await kata(["close", ref, "--done", "--message", MESSAGE, ...EVIDENCE.flatMap(e => ["--evidence", e]), "--as", "bob", "--json"]);
  for (const content of [running, mine]) await closeTask(await refOf(content));
  await app.edit(list([running, "in_progress"], [theirs, "completed"], [mine, "completed"]));
  if ((await issueOf(parent)).status === "open") await closeTask(parent);
  await app.edit(list([running, "in_progress"], [theirs, "pending"], [mine, "completed"]));
  expect((await issueOf(parent)).status).toBe("closed");
  expect((await issueOf(ref)).status).toBe("closed");
});
