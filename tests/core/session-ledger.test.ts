import { expect, test } from "bun:test";
import { createLedger, inboxSection, LEAD_RECIPIENT, PLAN_CLEARED } from "../../core/session-ledger";
import { cutPlan, MARK, NATIVE_WORDING, render } from "../../core/wording";
import type { Task } from "../../core/model";
import { inboxAgain, INBOX_EMPTY, INBOX_SECTION_CLEARED } from "../../core/wording";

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

test("an inbox request goes once, its withdrawal is told once, and an unread inbox withdraws nothing", () => {
  const ledger = createLedger(() => 0);
  const send = (sections: { inbox?: string; inboxTold?: true }) => { const sent = ledger.unsent(LEAD_RECIPIENT, [inboxSection(sections)]); sent.mark(); return sent.text; };
  expect(send({ inbox: "- hold" })).toBe("- hold");
  expect(send({ inbox: "- hold" })).toBe("");
  expect(send({})).toBe("");
  expect(send({ inbox: "" })).toBe(INBOX_EMPTY);
  expect(send({ inbox: "" })).toBe("");
  // The same request again is news after its withdrawal.
  expect(send({ inbox: "- hold" })).toBe("- hold");
  // Requests delivered as messages still stand, so only the section is withdrawn.
  expect(send({ inbox: "", inboxTold: true })).toBe(INBOX_SECTION_CLEARED);
});

test("an inbox sent again says it replaces the earlier one, so a request it dropped is withdrawn", () => {
  const ledger = createLedger(() => 0);
  const send = (inbox: string, inboxTold?: true) => { const sent = ledger.unsent(LEAD_RECIPIENT, [inboxSection({ inbox, inboxTold })]); sent.mark(); return sent.text; };
  expect(send("- hold\n- check")).not.toContain("Replaces");
  expect(send("- check")).toBe(inboxAgain("- check"));
  expect(send("- check\n- more", true)).toBe(inboxAgain("- check\n- more", true));
  // Nothing to replace after a withdrawal.
  send("");
  expect(send("- check")).toBe("- check");
});

test("a saved state that kept only the delivered mark still withdraws it", () => {
  const ledger = createLedger(() => 0);
  ledger.load({ inbox: { [LEAD_RECIPIENT]: { polledAt: 0, delivered: "- hold" } } });
  const sent = ledger.unsent(LEAD_RECIPIENT, [inboxSection({ inbox: "" })]);
  expect(sent.text).toBe(INBOX_EMPTY);
});

test("an inbox switched off or at another address is neither told as emptied nor as replaced, whatever the recipient's name", () => {
  for (const address of ["", "me/other"]) {
    const ledger = createLedger(() => 0);
    const send = (inbox: string, inboxAt: string) => { const sent = ledger.unsent("a-host-session", [inboxSection({ inbox, inboxAt })]); sent.mark(); return sent.text; };
    expect(send("- hold", "me/session")).toBe("- hold");
    expect(send("", address), address).toBe("");
    expect(send("- check", "me/session"), address).toBe("- check");
    if (address) expect(send("- more", address)).toBe("- more");
  }
});

test("a delivered mark saved with its address and no section record was never sent, so nothing withdraws it", () => {
  const ledger = createLedger(() => 0);
  ledger.load({ inbox: { [LEAD_RECIPIENT]: { delivered: "- hold", at: "me/session" } } });
  expect(ledger.unsent(LEAD_RECIPIENT, [inboxSection({ inbox: "", inboxAt: "me/session" })]).text).toBe("");
});

test("an inbox told on a tool result is held with its address, so another address neither clears nor replaces it", () => {
  const ledger = createLedger(() => 0);
  ledger.toldInbox("a-host-session", "- hold", "me/session");
  const send = (inbox: string, inboxAt: string) => ledger.unsent("a-host-session", [inboxSection({ inbox, inboxAt })]).text;
  expect(send("- hold", "me/session")).toBe("");
  expect(send("", "me/other")).toBe("");
  expect(send("- there", "me/other")).toBe("- there");
});

test("what a poll delivered is what the prompt's inbox section compares with", () => {
  const ledger = createLedger(() => 0);
  const prompt = (inbox: string) => ledger.unsent(LEAD_RECIPIENT, [inboxSection({ inbox })]).text;
  ledger.polled(LEAD_RECIPIENT, "- hold");
  expect(prompt("- hold")).toBe("");
  expect(prompt("")).toBe(INBOX_EMPTY);
  ledger.polled(LEAD_RECIPIENT, "");
  expect(prompt("")).toBe("");
});

test("a budget leaves the parts that no longer fit for a later prompt, and the first part always goes", () => {
  const ledger = createLedger(() => 0);
  const sent = ledger.unsent("lead", [{ name: "a", text: "x".repeat(60) }, { name: "b", text: "y".repeat(60) }, { name: "c", text: "z" }], 70);
  expect(sent.parts).toEqual(["x".repeat(60), "z"]);
  sent.mark();
  expect(ledger.unsent("lead", [{ name: "b", text: "y".repeat(60) }]).text).toBe("y".repeat(60));
  expect(ledger.unsent("lead", [{ name: "b", text: "y".repeat(200) }], 10).text).toBe("y".repeat(200));
});

test("a section over the budget on its own goes cut, once per version, and is not held as its full text", () => {
  const ledger = createLedger(() => 0);
  const cut = (text: string, limit: number) => text.slice(0, limit);
  const send = (text: string, budget?: number) => { const sent = ledger.unsent("lead", [{ name: "plan", text, cut }], budget); sent.mark(); return sent.text; };
  const long = "x".repeat(60);
  expect(send(long, 20)).toBe("x".repeat(20));
  expect(send(long, 20)).toBe("");
  expect(send(`${long}y`, 20)).toBe("x".repeat(20));
  expect(send(`${long}y`)).toBe(`${long}y`);
  expect(send("short", 20)).toBe("short");
});

test("a plan cut to fit keeps open items before finished ones and counts what it leaves out", () => {
  const item = (mark: string, i: number) => `  ${mark} Step ${i} (demo#a${i})`;
  const lines = ["Kata parent demo#p1: 30/40 done", "Plan:", ...Array.from({ length: 40 }, (_, i) => item(i < 30 ? MARK.completed : MARK.pending, i))];
  const out = cutPlan(lines.join("\n"), 500, NATIVE_WORDING);
  expect(out.length).toBeLessThanOrEqual(500);
  const kept = out.split("\n").slice(0, -1);
  expect(kept.every(line => lines.includes(line))).toBe(true);
  expect(kept.filter(line => line.startsWith(`  ${MARK.pending}`))).toHaveLength(10);
  const shown = kept.filter(line => line.startsWith("  [")).length;
  expect(out.split("\n").at(-1)).toContain(`${40 - shown} more`);
  expect(out).toContain(NATIVE_WORDING.refresh);
});

test("a plan cut to fit keeps every line of a shown item's blocker and none of a left-out one's", () => {
  const tasks: Task[] = Array.from({ length: 12 }, (_, i) => ({ ref: `demo#a${i}`, content: `Step ${i}.`, phase: "Plan", status: "blocked", blocker: `first ${i}.\nwhy ${i}.\n\nnext ${i}.` }));
  const out = cutPlan(render({ parent: "demo#p1", workspace: "/w", tasks, auto: false, local: false }, NATIVE_WORDING, () => "", () => false), 500, NATIVE_WORDING);
  expect(out.length).toBeLessThanOrEqual(500);
  const shown = tasks.map((_, i) => out.includes(`Step ${i}.`));
  expect(shown).toContain(true);
  expect(shown).toContain(false);
  for (const line of ["why", "next"]) expect(tasks.map((_, i) => out.includes(`${line} ${i}.`))).toEqual(shown);
  expect(out).toContain(`${shown.filter(s => !s).length} more`);
});

test("a plan cut to fit keeps every step line of a shown item and none of a left-out one's", () => {
  const tasks: Task[] = Array.from({ length: 12 }, (_, i) => ({ ref: `demo#a${i}`, content: `Step ${i}.`, phase: "Plan", status: "in_progress", steps: ["first", "next"].map(text => ({ id: text, text: `${text} ${i}.`, done: false })) }));
  const out = cutPlan(render({ parent: "demo#p1", workspace: "/w", tasks }, NATIVE_WORDING, () => "", () => false), 500, NATIVE_WORDING);
  expect(out.length).toBeLessThanOrEqual(500);
  const shown = tasks.map((_, i) => out.includes(`Step ${i}.`));
  expect(shown).toContain(true);
  expect(shown).toContain(false);
  for (const text of ["first", "next"]) expect(tasks.map((_, i) => out.includes(`${text} ${i}.`))).toEqual(shown);
  expect(out).toContain(`${shown.filter(s => !s).length} more`);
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
