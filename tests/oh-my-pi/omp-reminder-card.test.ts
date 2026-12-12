import { expect, test } from "bun:test";
import { v2Fixture } from "./v2-fixture";

const { host, issue, kata, down } = v2Fixture();

const reminderAs = (id: string, ...todos: [string, string][]) => ({ type: "event", id, event: { type: "todo_reminder", todos: todos.map(([content, status]) => ({ content, status })), attempt: 1, maxAttempts: 3 } });
// Each call is a block omp has not drawn before: a card keeps the answer it was first drawn with.
let blocks = 0;
const reminder = (...todos: [string, string][]) => reminderAs(`reminder-${++blocks}`, ...todos);
const childRef = async (parent: string, title: string) => {
  const child = (await kata(["show", parent, "--json"])).children.find((c: any) => c.title === title);
  return `${parent.split("#")[0]}#${child.short_id}`;
};

test("the reminder card names the plan parent and each open item's Kata ref", async () => {
  const app = host(); await app.event("session_start");
  try {
    const parent = await app.init(["Patch parser", "Write docs", "Ship it"]);
    const patch = await childRef(parent, "Patch parser"), docs = await childRef(parent, "Write docs");
    expect(app.present(reminder(["Patch parser", "in_progress"], ["Write docs", "pending"], ["Ship it", "completed"]))).toEqual({
      compact: { label: `Kata plan ${parent}`, rows: [`${patch} Patch parser (in progress)`, `${docs} Write docs (pending)`] },
    });
  } finally { await app.event("session_shutdown"); }
});

test("a ticket item shows its ticket's ref, and a plan with no parent is labelled Kata", async () => {
  const ticket = `v2test#${await issue("Reminder ticket")}`;
  const app = host(); await app.event("session_start");
  try {
    await app.init([`${ticket}: Fix the bug`]);
    expect(app.present(reminder([`${ticket}: Fix the bug`, "pending"]))).toEqual({ compact: { label: "Kata", rows: [`${ticket} Fix the bug (pending)`] } });
  } finally { await app.event("session_shutdown"); }
});

test("an open item with no Kata ref is drawn without one beside an item that has one", async () => {
  const app = host(); await app.event("session_start");
  try {
    const parent = await app.init(["Patch parser"]);
    const patch = await childRef(parent, "Patch parser");
    expect(app.present(reminder(["Patch parser", "pending"], ["Unplanned step", "in_progress"]))).toEqual({
      compact: { label: `Kata plan ${parent}`, rows: [`${patch} Patch parser (pending)`, "Unplanned step (in progress)"] },
    });
  } finally { await app.event("session_shutdown"); }
});

test("omp draws its own card when no open item maps to a Kata ref, for other blocks, or when Kata is not the backend", async () => {
  const app = host(); await app.event("session_start");
  try {
    await app.init(["Patch parser", "Write docs"]);
    expect(app.present(reminder(["Unplanned step", "pending"]))).toBeUndefined();
    expect(app.present(reminder(["Patch parser", "completed"]))).toBeUndefined();
    expect(app.present({ type: "event", id: "e", event: { type: "ttsr_triggered", rules: [] } })).toBeUndefined();
    expect(app.present({ type: "toolCall", id: "t", toolName: "todo", args: {}, isError: false, isPartial: false })).toBeUndefined();
    expect(app.present(reminder(["Patch parser", "pending"]))).toBeDefined();
    await app.backend("native");
    expect(app.present(reminder(["Patch parser", "pending"]))).toBeUndefined();
  } finally { await app.backend("kata"); await app.event("session_shutdown"); }
});

test("an omp without transcript presenters gets none registered", async () => {
  const app = host({ noTranscriptPresenters: true }); await app.event("session_start");
  try { expect(app.presenters).toHaveLength(0); } finally { await app.event("session_shutdown"); }
});

test("a ticket item with no Kata ref is shown as written", async () => {
  const app = host(); await app.event("session_start");
  try {
    const parent = await app.init(["Patch parser"]);
    const patch = await childRef(parent, "Patch parser");
    expect(app.present(reminder(["Patch parser", "pending"], ["v2test#zz99: Fix X", "pending"]))).toEqual({
      compact: { label: `Kata plan ${parent}`, rows: [`${patch} Patch parser (pending)`, "v2test#zz99: Fix X (pending)"] },
    });
  } finally { await app.event("session_shutdown"); }
});

test("a block id keeps the answer it was first given, until the session changes", async () => {
  const app = host(); await app.event("session_start");
  try {
    const parent = await app.init(["Patch parser"]);
    const patch = await childRef(parent, "Patch parser");
    const card = { compact: { label: `Kata plan ${parent}`, rows: [`${patch} Patch parser (pending)`] } };
    expect(app.present(reminderAs("same", ["Patch parser", "pending"]))).toEqual(card);
    await app.backend("native");
    expect(app.present(reminderAs("same", ["Patch parser", "pending"]))).toEqual(card);
    expect(app.present(reminderAs("other", ["Patch parser", "pending"]))).toBeUndefined();
    await app.switchSession("next-session");
    expect(app.present(reminderAs("same", ["Patch parser", "pending"]))).toBeUndefined();
  } finally { await app.backend("kata"); await app.event("session_shutdown"); }
});

test("a reminder first drawn while Kata was not the backend stays omp's after the backend changes", async () => {
  const app = host(); await app.event("session_start");
  try {
    const parent = await app.init(["Patch parser"]);
    await app.backend("native");
    expect(app.present(reminderAs("early", ["Patch parser", "pending"]))).toBeUndefined();
    await app.backend("kata");
    expect(app.present(reminderAs("early", ["Patch parser", "pending"]))).toBeUndefined();
    expect(app.present(reminderAs("late", ["Patch parser", "pending"]))).toEqual({ compact: { label: `Kata plan ${parent}`, rows: [expect.stringContaining("Patch parser (pending)")] } });
  } finally { await app.backend("kata"); await app.event("session_shutdown"); }
});

test("a local plan, drawn while Kata is unreachable, leaves the reminder to omp", async () => {
  let unreachable = false;
  const app = host({ before: () => unreachable ? down() : undefined }); await app.event("session_start");
  try {
    unreachable = true;
    const result = await app.call({ op: "init", items: ["Offline step"] });
    expect(result.isError).toBeUndefined();
    expect(app.present(reminder(["Offline step", "pending"]))).toBeUndefined();
  } finally { unreachable = false; await app.event("session_shutdown"); }
});
