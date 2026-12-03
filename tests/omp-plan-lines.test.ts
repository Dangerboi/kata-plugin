import { expect, test } from "bun:test";
import { v2Fixture } from "./v2-fixture";
import { LIMITS } from "../core/limits";

// The Kata lines an omp todo result carries for the refs it created and for a ticket item Kata cannot track, and the refs the stop reminder gets.
const { host, issue, kata } = v2Fixture();
const textOf = (result: { content: { text: string }[] }) => result.content.map(c => c.text).join("\n");
const reminderBlock = (id: string, ...todos: [string, string][]) => ({ type: "event", id, event: { type: "todo_reminder", todos: todos.map(([content, status]) => ({ content, status })), attempt: 1, maxAttempts: 3 } });

test("an append whose ticket does not exist ends the result with one line naming the reason and the way out, and says it once", async () => {
  const app = host(); await app.event("session_start"); await app.contractReady;
  await app.init(["Plan one"]);
  const ghost = "v2test#zzzzzz";
  const appended = textOf(await app.call({ op: "append", items: [`${ghost}: implement power`] }));
  expect(appended).toContain(`Kata: item "${ghost}: implement power" is not tracked: ${ghost} was not found (kata show).`);
  expect(appended).toContain("todo rm and append");
  const again = textOf(await app.call({ op: "append", items: ["Plan two"] }));
  expect(again).not.toContain("is not tracked");
  await app.event("session_shutdown");
});

test("a ticket item that is closed, or held by another actor, says so in the same line", async () => {
  const app = host(); await app.event("session_start"); await app.contractReady;
  await app.init(["Plan one"]);
  const closed = `v2test#${await issue("Closed ticket")}`;
  await kata(["close", closed, "--done", "--message", "Closed before the plan named it, so the plugin leaves it alone.", "--test", "setup", "--json"]);
  const result = textOf(await app.call({ op: "append", items: [`${closed}: late step`] }));
  expect(result).toContain(`Kata: item "${closed}: late step" is not tracked: ${closed} is already closed`);
  const foreign = `v2test#${await issue("Someone else's ticket")}`;
  await kata(["claim", foreign, "--as", "someone-else", "--json"]);
  const held = textOf(await app.call({ op: "append", items: [`${foreign}: foreign step`] }));
  expect(held).toContain(`Kata: item "${foreign}: foreign step" is not tracked: ${foreign} is held by another`);
  await app.event("session_shutdown");
});

test("a result whose list adds a task before its pass answered says the refs are not assigned yet; one that adds none says nothing", async () => {
  const app = host(); await app.event("session_start"); await app.contractReady;
  await app.init(["Plan one", "Plan two"]);
  const release = app.holdReplace();
  const added = textOf(await app.call({ op: "append", items: ["Plan three"] }));
  expect(added).toContain("Kata: refs not assigned yet; they come with the next prompt.");
  const unchanged = textOf(await app.call({ op: "start", task: "Plan two" }));
  expect(unchanged).not.toContain("refs not assigned yet");
  release(); await app.settled();
  await app.event("session_shutdown");
}, 4 * LIMITS.todoApplyMs);

test("the stop reminder is preceded by a hidden message with the Kata ref of each open item", async () => {
  const sent: unknown[][] = [];
  const app = host({ sendMessage: (...args: unknown[]) => sent.push(args) }); await app.event("session_start"); await app.contractReady;
  const parent = await app.init(["Patch parser", "Ship it"]);
  const child = (await kata(["show", parent, "--json"])).children.find((c: any) => c.title === "Patch parser");
  const ref = `${parent.split("#")[0]}#${child.short_id}`;
  await app.event("todo_reminder", reminderBlock("r1", ["Patch parser", "in_progress"], ["Ship it", "completed"]).event);
  expect(sent).toHaveLength(1);
  const [message, options] = sent[0] as [{ content: string; display: boolean }, { deliverAs: string }];
  expect(message.content).toContain(`- ${ref} Patch parser`);
  expect(message.content).not.toContain("Ship it");
  expect(message.display).toBe(false);
  expect(options.deliverAs).toBe("nextTurn");
  await app.event("todo_reminder", reminderBlock("r2", ["Unplanned step", "pending"]).event);
  expect(sent).toHaveLength(1);
  await app.event("session_shutdown");
});
