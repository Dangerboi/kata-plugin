import { expect, test } from "bun:test";
import { createAttention } from "../../core/attention";
import type { OwnerGuard } from "../../core/platform";
import type { Kata } from "../../core/kata-cli";
import { sessionParentKeys } from "../../core/model";
import { settlementStore } from "./settlement-fixture";

// Whose claim lapsed is the ownership check's answer (`gone`, see claim-expiry-guard.test.ts): what settlement and attention do with it.
const { store, settlementOver, heldCloses, markAuto, kata } = settlementStore("claim-expiry-settlement", "expiry");
const KEYS = sessionParentKeys("omp");

test("a held close of a lapsed item is dropped with nothing written, and one of an item still held goes on", async () => {
  const held = heldCloses(), made: string[] = [];
  const lapsed = await store.ticketRef("Lapsed item"), kept = await store.ticketRef("Held item");
  const settlement = settlementOver({ held, gone: async (_job, ref) => ref === lapsed, performHeld: async (_job, ref) => { made.push(ref); } });
  for (const ref of [lapsed, kept]) held.hold(ref, store.cwd, { args: ["close", ref, "--done"], holder: "lead", mark: held.markOf((await store.show(ref)).issue) });
  await settlement.drain({} as never);
  expect(made).toEqual([kept]);
  expect(held.has(lapsed)).toBe(false);
});

test("an automatic parent whose claim lapsed is neither closed nor marked", async () => {
  const parent = await store.ticketRef("Automatic parent");
  await markAuto(parent, "settle-session");
  const child = await store.ticketRef("Finished child");
  await kata(["edit", child, "--parent", parent]);
  await kata(["close", child, "--done", "--message", "Implemented and verified by the test suite run.", "--evidence", "test:bun test"]);
  const before = (await store.show(parent)).issue;
  const settlement = settlementOver({ gone: async (_job, ref) => ref === parent });
  settlement.addAutoParent({ parent, workspace: store.cwd, sessionId: "settle-session", auto: true });
  await settlement.drain({} as never, { ending: true });
  expect((await store.show(parent)).issue).toEqual(before);
  expect(before.metadata?.[KEYS.auto]).toBe(true);
  expect(settlement.owes()).toBe(false);
});

test("with claims keeping their expiry a detached end carries the deadline guard", async () => {
  for (const keeps of [true, false]) {
    const guards: (OwnerGuard | undefined)[] = [];
    const attention = createAttention({
      harness: "pi", namespace: "pi", executable: "kata", platform: { pid: 7, env: { get: () => undefined, set: () => {} } }, httpTimeout: () => undefined, now: () => 0,
      kata: { run: async () => "", argv: (args: string[]) => args, fresh: (job: unknown) => job } as unknown as Kata,
      keepsExpiry: () => keeps, dropExpiry: async () => {}, startFollows: () => true, delegateTeammates: () => [], log: () => {},
      owned: async () => ({ owner: "a", metadata: {} }) as never,
      detached: (_file, _args, options) => { guards.push(options.guard); },
    });
    await attention.enter({}, { id: "s", cwd: "/w", hostCwd: "/w" }, () => attention.startParent({}, "p#abc1", "/w"));
    attention.detachStarted();
    expect(guards.map(guard => guard?.deadline)).toEqual([keeps ? true : undefined]);
  }
});

test("a close a lapse dropped stays dropped when the saved state still names its project's old name", async () => {
  const dropped = new Set<string>();
  const settlement = settlementOver({ droppedCloses: { drop: id => { dropped.add(id); }, undrop: id => { dropped.delete(id); }, wasDropped: id => dropped.has(id) } });
  settlement.pendTicketClose("oldname#abc1", { key: "close-key", message: "Done.", evidence: [], comment: "" }, store.cwd);
  const saved = structuredClone(settlement.snapshot());
  settlement.renamePlan(ref => ref.replace("oldname#", "newname#"));
  expect(settlement.dropLapsed("newname#abc1").dropped).toBe(true);
  settlement.restore(saved, { arm: false });
  expect(settlement.snapshot().pendingCloses).toBeUndefined();
});

test("a ticket close asked for again after a lapse dropped it survives a restart", () => {
  const dropped = new Set<string>();
  const settlement = settlementOver({ droppedCloses: { drop: id => { dropped.add(id); }, undrop: id => { dropped.delete(id); }, wasDropped: id => dropped.has(id) } });
  const close = { key: "close-key", message: "Done.", evidence: [], comment: "" };
  settlement.pendTicketClose("p#abc1", close, store.cwd);
  expect(settlement.dropLapsed("p#abc1").dropped).toBe(true);
  settlement.pendTicketClose("p#abc1", close, store.cwd);
  settlement.restore(structuredClone(settlement.snapshot()), { arm: false });
  expect(settlement.snapshot().pendingCloses?.length).toBe(1);
});
