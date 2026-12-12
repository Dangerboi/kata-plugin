import { expect, test } from "bun:test";
import { createLedger, LEAD_RECIPIENT, PLAN_CLEARED } from "../../core/session-ledger";

const plan = "Current plan (refs in parentheses):\nTasks:\n  [ ] A (demo#ab12)";

test("a section goes once until it changes, and stays due until its mark is applied", () => {
  const ledger = createLedger(() => 0);
  const first = ledger.unsent(LEAD_RECIPIENT, [{ name: "rules", text: "the rules" }, { name: "plan", text: plan }]);
  expect(first.parts).toEqual(["the rules", plan]);
  // A hook cut off before it marked: a second look finds all of it still due.
  expect(ledger.unsent(LEAD_RECIPIENT, [{ name: "rules", text: "the rules" }]).text).toBe("the rules");
  first.mark();
  expect(ledger.unsent(LEAD_RECIPIENT, [{ name: "rules", text: "the rules" }, { name: "plan", text: plan }]).text).toBe("");
  expect(ledger.unsent(LEAD_RECIPIENT, [{ name: "plan", text: `${plan}\n  [ ] B (demo#cd34)` }]).text).toContain("demo#cd34");
  // Another recipient holds nothing.
  expect(ledger.unsent("child", [{ name: "rules", text: "the rules" }]).text).toBe("the rules");
});

test("a plan known to be empty clears what the model holds once; one not read yet changes nothing", () => {
  const ledger = createLedger(() => 0);
  const send = (recipient: string, text: string | undefined) => { const sent = ledger.unsent(recipient, [{ name: "plan", text, cleared: PLAN_CLEARED }]); sent.mark(); return sent.text; };
  expect(send(LEAD_RECIPIENT, plan)).toContain("demo#ab12");
  expect(send(LEAD_RECIPIENT, undefined)).toBe("");
  expect(send(LEAD_RECIPIENT, "")).toBe(PLAN_CLEARED);
  expect(send(LEAD_RECIPIENT, "")).toBe("");
  // A recipient that never held a plan has none to clear.
  expect(send("child", "")).toBe("");
  // After a clear the next plan is news again.
  expect(send(LEAD_RECIPIENT, plan)).toContain("demo#ab12");
});

test("a budget leaves the parts that no longer fit for a later prompt, and the first part always goes", () => {
  const ledger = createLedger(() => 0);
  const sent = ledger.unsent("lead", [{ name: "a", text: "x".repeat(60) }, { name: "b", text: "y".repeat(60) }, { name: "c", text: "z" }], 70);
  expect(sent.parts).toEqual(["x".repeat(60), "z"]);
  sent.mark();
  expect(ledger.unsent("lead", [{ name: "b", text: "y".repeat(60) }]).text).toBe("y".repeat(60));
  expect(ledger.unsent("lead", [{ name: "b", text: "y".repeat(200) }], 10).text).toBe("y".repeat(200));
});

test("a person's prompt starts the reminder count again, and a reminder waits for progress", () => {
  const ledger = createLedger(() => 0);
  expect([ledger.reminders, ledger.progressed]).toEqual([0, true]);
  ledger.reminded();
  ledger.reminded();
  expect([ledger.reminders, ledger.progressed]).toEqual([2, false]);
  ledger.input();
  expect([ledger.reminders, ledger.progressed]).toEqual([0, true]);
  ledger.reminded();
  ledger.progress();
  expect([ledger.reminders, ledger.progressed]).toEqual([1, true]);
});

test("what a ledger saves comes back whole, and a compaction forgets a recipient's sections and inbox mark but not its poll time", () => {
  let now = 100;
  const ledger = createLedger(() => now);
  ledger.unsent(LEAD_RECIPIENT, [{ name: "rules", text: "r" }]).mark();
  ledger.polled(LEAD_RECIPIENT, "inbox text");
  ledger.reminded();
  const saved = ledger.saved();
  const again = createLedger(() => now);
  again.load(JSON.parse(JSON.stringify(saved)));
  expect(again.saved()).toEqual(saved);
  expect(again.reminders).toBe(1);
  expect(again.inbox(LEAD_RECIPIENT)).toEqual({ polledAt: 100, delivered: "inbox text" });
  expect(again.unsent(LEAD_RECIPIENT, [{ name: "rules", text: "r" }]).text).toBe("");
  now = 200;
  again.forget(LEAD_RECIPIENT);
  expect(again.unsent(LEAD_RECIPIENT, [{ name: "rules", text: "r" }]).text).toBe("r");
  expect(again.inbox(LEAD_RECIPIENT)).toEqual({ polledAt: 100 });
  expect(createLedger(() => 0).saved()).toBeUndefined();
});

test("a transcript's record of the sections is read back only where it is well formed", () => {
  const ledger = createLedger(() => 0);
  // The shape before recipients existed (a section by name) holds nothing the ledger can use.
  ledger.importTold({ todo: "hash", lead: { todo: "abc", inbox: 3 }, other: "x" });
  expect(ledger.exportTold()).toEqual({ lead: { todo: "abc" } });
});
