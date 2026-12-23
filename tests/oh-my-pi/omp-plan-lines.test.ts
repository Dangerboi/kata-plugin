import { expect, test } from "bun:test";
import { v2Fixture } from "./v2-fixture";
import { LIMITS } from "../../plugins/oh-my-pi/core/limits";
import { MISSING_ID, shortened } from "../support/kata-fixture";
import { testKataMeets } from "../support/kata-version";

// The Kata lines an omp todo result carries for the refs it created and for a ticket item Kata cannot track, and the refs the stop reminder gets.
const { host, issue, kata, childRef } = v2Fixture();
const quick = (body: () => Promise<void>) => shortened(LIMITS, "todoApplyMs", 1500, body);
const textOf = (result: { content: { text: string }[] }) => result.content.map(c => c.text).join("\n");
const reminderBlock = (id: string, ...todos: [string, string][]) => ({ type: "event", id, event: { type: "todo_reminder", todos: todos.map(([content, status]) => ({ content, status })), attempt: 1, maxAttempts: 3 } });

test("an append whose ticket does not exist ends the result with one line naming the reason and the way out, and says it once", async () => {
  const app = host(); await app.event("session_start"); await app.contractReady;
  await app.init(["Plan one"]);
  const ghost = `v2test#${MISSING_ID}`;
  const appended = textOf(await app.call({ op: "append", items: [`${ghost}: implement power`] }));
  expect(appended).toContain(`Kata: item "${ghost}: implement power"`);
  expect(appended).toContain(`${ghost} was not found`);
  expect(appended).toContain("todo rm and append");
  const again = textOf(await app.call({ op: "append", items: ["Plan two"] }));
  expect(appended).toContain("is not tracked");
  expect(again).not.toContain("is not tracked");
  await app.event("session_shutdown");
});

test("every unresolved item of one call is named, a ref of a project that does not exist counts as not found, and a list refused at the first plan is told once", async () => {
  const app = host(); await app.event("session_start"); await app.contractReady;
  const nowhere = "nosuchproject#abcd", ghost = `v2test#${MISSING_ID}`;
  const first = textOf(await app.call({ op: "init", items: [`${nowhere}: first`, `${ghost}: second`, "Plain first"] }));
  expect(first).toContain(`Kata: item "${nowhere}: first"`);
  expect(first).toContain(`${nowhere} was not found`);
  expect(first).toContain(`Kata: item "${ghost}: second"`);
  expect(first).toContain(`${ghost} was not found`);
  const again = textOf(await app.call({ op: "append", items: ["Another plain"] }));
  expect(first).toContain("is not tracked");
  expect(again).not.toContain("is not tracked");
  await app.event("session_shutdown");
});

test("a first list whose ticket items are all refused still starts the plan with its other items", async () => {
  const app = host(); await app.event("session_start"); await app.contractReady;
  const ghost = `v2test#${MISSING_ID}`;
  const first = textOf(await app.call({ op: "init", items: [`${ghost}: second`, "Plain first", "Plain second"] }));
  expect(first).toContain(`Kata: item "${ghost}: second" is not tracked`);
  const titles = (await kata(["list", "--project", "v2test", "--status", "all", "--limit", "200", "--json"])).issues.map((i: any) => i.title);
  expect(titles).toEqual(expect.arrayContaining(["Plain first", "Plain second"]));
  await app.event("session_shutdown");
});

test("a first list of only ticket items starts the plan with the ones Kata can track and tells the one it cannot", async () => {
  const app = host(); await app.event("session_start"); await app.contractReady;
  const ghost = `v2test#${MISSING_ID}`, real = `v2test#${await issue("Real first ticket")}`;
  const first = textOf(await app.call({ op: "init", items: [`${ghost}: a`, `${real}: b`] }));
  expect(first).toContain(`Kata: item "${ghost}: a" is not tracked`);
  expect(first).toContain(`${real}: b`);
  expect(first.match(/is not tracked/g)).toHaveLength(1);
  // The plan started with the ticket Kata can track: the next prompt's plan section holds it and not the other.
  const sent = (await app.event("before_agent_start", { systemPrompt: ["base"] }))?.message?.content ?? "";
  expect(sent).toContain(real);
  expect(sent).not.toContain(ghost);
  await app.event("session_shutdown");
});

test("a ticket item removed from the list and added again is told again", async () => {
  const app = host(); await app.event("session_start"); await app.contractReady;
  await app.init(["Plan one"]);
  const nowhere = `v2test#${MISSING_ID}`;
  const line = `Kata: item "${nowhere}: gone" is not tracked: ${nowhere} was not found (kata show).`;
  expect(textOf(await app.call({ op: "append", items: [`${nowhere}: gone`] }))).toContain(line);
  expect(textOf(await app.call({ op: "append", items: ["Another plain"] }))).not.toContain("is not tracked");
  await app.call({ op: "rm", task: `${nowhere}: gone`, message: "Not needed any more" });
  expect(textOf(await app.call({ op: "append", items: [`${nowhere}: gone`] }))).toContain(line);
  await app.event("session_shutdown");
});

test("a ticket item that is closed, or held by another actor, says so in the same line", async () => {
  const app = host(); await app.event("session_start"); await app.contractReady;
  await app.init(["Plan one"]);
  const closed = `v2test#${await issue("Closed ticket")}`;
  await kata(["close", closed, "--done", "--message", "Closed before the plan named it, so the plugin leaves it alone.", "--test", "setup", "--json"]);
  const result = textOf(await app.call({ op: "append", items: [`${closed}: late step`] }));
  expect(result).toContain(`Kata: item "${closed}: late step"`);
  expect(result).toContain(`${closed} is already closed`);
  const foreign = `v2test#${await issue("Someone else's ticket")}`;
  await kata(["claim", foreign, "--as", "someone-else", "--json"]);
  const held = textOf(await app.call({ op: "append", items: [`${foreign}: foreign step`] }));
  expect(held).toContain(`Kata: item "${foreign}: foreign step"`);
  expect(held).toContain(`${foreign} is held by another`);
  if (testKataMeets("0.27.0")) expect(held).toContain(`It is owned by someone-else. If it was assigned to you on its Kata page (a local Kata only), run \`kata claim ${foreign}`);
  await app.event("session_shutdown");
});

test("a ticket item closed as a duplicate or superseded names the ticket that replaced it; any other close keeps the plain line", async () => {
  const app = host(); await app.event("session_start"); await app.contractReady;
  await app.init(["Plan one"]);
  const target = `v2test#${await issue("Replacement")}`;
  const dup = `v2test#${await issue("Duplicate ticket")}`, sup = `v2test#${await issue("Superseded ticket")}`, wont = `v2test#${await issue("Wontfix ticket")}`;
  await kata(["close", dup, "--duplicate-of", target, "--message", "Same work as the replacement ticket.", "--json"]);
  await kata(["close", sup, "--superseded-by", target, "--message", "The replacement ticket covers it now.", "--json"]);
  await kata(["close", wont, "--wontfix", "--message", "Decided against it, since the change would break the public interface for no gain here.", "--json"]);
  const duplicate = textOf(await app.call({ op: "append", items: [`${dup}: late step`] }));
  const plain = (ref: string) => `${ref} is already closed, and the plugin never reopens a ticket`;
  if (testKataMeets("0.27.0")) expect(duplicate).toContain(`${dup} is already closed as duplicate of ${target}; name ${target} as the ticket instead`);
  else { expect(duplicate).toContain(plain(dup)); expect(duplicate).not.toContain("as the ticket instead"); }
  const superseded = textOf(await app.call({ op: "append", items: [`${sup}: late step`] }));
  if (testKataMeets("0.27.0")) expect(superseded).toContain(`${sup} is already closed as superseded by ${target}; name ${target} as the ticket instead`);
  else { expect(superseded).toContain(plain(sup)); expect(superseded).not.toContain("as the ticket instead"); }
  const wontfix = textOf(await app.call({ op: "append", items: [`${wont}: late step`] }));
  expect(wontfix).toContain(`${wont} is already closed, and the plugin never reopens a ticket`);
  expect(wontfix).not.toContain("as the ticket instead");
  await app.event("session_shutdown");
});

test("a ticket item closed as a duplicate of a ticket that is closed too does not tell the model to name that ticket", async () => {
  if (!testKataMeets("0.27.0")) return;
  const app = host(); await app.event("session_start"); await app.contractReady;
  await app.init(["Plan one"]);
  const target = `v2test#${await issue("Replacement")}`, dup = `v2test#${await issue("Duplicate ticket")}`;
  await kata(["close", dup, "--duplicate-of", target, "--message", "Same work as the replacement ticket.", "--json"]);
  await kata(["close", target, "--wontfix", "--message", "Decided against it, since the change would break the public interface for no gain here.", "--json"]);
  const text = textOf(await app.call({ op: "append", items: [`${dup}: late step`] }));
  expect(text).toContain(`${dup} is already closed as duplicate of ${target}, which is closed too`);
  expect(text).not.toContain("as the ticket instead");
  await app.event("session_shutdown");
});

test("a result whose list adds a task before its pass answered says the refs are not assigned yet; one that adds none says nothing", quick(async () => {
  const app = host(); await app.event("session_start"); await app.contractReady;
  await app.init(["Plan one", "Plan two"]);
  const release = app.holdReplace();
  const added = textOf(await app.call({ op: "append", items: ["Plan three"] }));
  expect(added).toContain("Kata: refs not assigned yet");
  const unchanged = textOf(await app.call({ op: "start", task: "Plan two" }));
  expect(unchanged).not.toContain("refs not assigned yet");
  const ticket = `v2test#${await issue("Ticket while held")}`;
  const ticketOnly = textOf(await app.call({ op: "append", items: [`${ticket}: ticket step`] }));
  expect(ticketOnly).not.toContain("refs not assigned yet");
  release(); await app.settled();
  await app.event("session_shutdown");
}), 4 * LIMITS.todoApplyMs);

test("the stop reminder is followed by a steered hidden message with the ref of each open item that is the lead's to close", async () => {
  const sent: unknown[][] = [];
  const app = host({ sendMessage: (...args: unknown[]) => sent.push(args) }); await app.event("session_start"); await app.contractReady;
  const ticket = `v2test#${await issue("Reminder ticket")}`;
  const parent = await app.init(["Patch parser", "Ship it", "Closed outside", `${ticket}: ticket step`]);
  const [patch, outside] = [await childRef(parent, "Patch parser"), await childRef(parent, "Closed outside")];
  // Closed from the shell, with the plan's memory unaware: the reminder reads Kata first, so it does not list the task.
  await kata(["close", outside, "--done", "--message", "Closed in the shell before the reminder fired, with its evidence.", "--test", "setup", "--json"]);
  const todos: [string, string][] = [["Patch parser", "in_progress"], ["Ship it", "completed"], ["Closed outside", "pending"], [`${ticket}: ticket step`, "pending"]];
  await app.event("todo_reminder", reminderBlock("r1", ...todos).event);
  expect(sent).toHaveLength(1);
  const [message, options] = sent[0] as [{ content: string; display: boolean }, { deliverAs: string }];
  expect(message.content).toContain(`- ${patch} Patch parser`);
  expect(message.content).toContain(`- ${ticket} ticket step (ticket item)`);
  expect(message.content).toContain("its ticket stays open");
  expect(message.content).not.toContain("Ship it");
  expect(message.content).not.toContain(outside);
  expect(message.display).toBe(false);
  expect(options.deliverAs).toBe("steer");
  await app.event("todo_reminder", reminderBlock("r2", ["Unplanned step", "pending"]).event);
  expect(sent).toHaveLength(1);
  await app.event("session_shutdown");
});
