import { expect, test } from "bun:test";
import { KataError, NO_JOB } from "../../core/kata-cli";
import { LIMITS } from "../../core/limits";
import { MAX_FAILURES, type CloseRequest, type TaskClose } from "../../core/settlement";
import { EVIDENCE, MESSAGE as message, retryNote, unique } from "../support/kata-fixture";
import { testKataMeets } from "../support/kata-version";
import { sessionParentKeys } from "../../core/model";
import { settlementStore } from "./settlement-fixture";
const PARENT = sessionParentKeys("omp");
const PROJECT = "settlement-test";
const { store, kata, runKata: runThrough, markAuto, heldCloses, settlementOver } = settlementStore("settlement", PROJECT);
const { cwd, show, closesOf } = store;
const SESSION = "settle-session";

// A qualified ref for a new issue; an automatic parent carries the session markers.
async function create(title: string, options: { parent?: string; auto?: boolean } = {}) {
  const short = await store.issue(`${title} ${unique()}`, { parent: options.parent });
  const ref = `${PROJECT}#${short}`;
  if (options.auto) await markAuto(ref, SESSION);
  return ref;
}
const closeDone = (ref: string) => kata(["close", ref, "--done", "--message", message, "--evidence", EVIDENCE[0]]);
const closeWontfix = (ref: string) => kata(["close", ref, "--wontfix", "--message", `${message} The task was intentionally retired without asserting completion.`]);
const labels = async (ref: string) => (await show(ref)).labels.map((l: any) => l.label);
const throttled = () => new KataError("sibling-close throttle", { exit: 1, code: "sibling_throttle" });
const change = { message, evidence: ["test:x"] };
const taskOf = async (ref: string) => ({ ref, content: "A task", phase: "Phase", status: "in_progress" as const, revision: (await show(ref)).issue.revision });
const request: CloseRequest = { key: "k", message, evidence: ["test:x"] };

// The timer is armed a short margin after a close is due, so the retry finds it due.
const expectArmedFor = (delay: number | undefined, due: number) => { expect(delay).toBeGreaterThan(due); expect(delay).toBe(due + LIMITS.timerMarginMs); };

// Real Kata, a fake clock and a fake timer. `fail` makes a Kata call throw before it runs.
function build(options: { fail?: (args: string[]) => Error | undefined; running?: () => boolean } = {}) {
  let now = 1_000_000, due = 0;
  const timers = new Set<() => void>(), delays: number[] = [], calls: string[][] = [], flagged: { ref: string; error: unknown }[] = [], performed: string[] = [], itemsOpen = new Set<string>(), dropped: [string, string][] = [];
  const handlers: { task: (pending: TaskClose) => Promise<void>; ticket: (ticket: string) => Promise<void>; ticketDropped: (ticket: string, reason: string) => Promise<void> } = {
    ticketDropped: async (ticket, reason) => { dropped.push([ticket, reason]); },
    task: async pending => { performed.push(pending.task.ref); await closeDone(pending.task.ref); },
    ticket: async ticket => { performed.push(ticket); await closeDone(ticket); },
  };
  const runKata = async (args: string[]) => {
    calls.push(args);
    const error = options.fail?.(args);
    if (error) throw error;
    return runThrough(args);
  };
  const held = heldCloses();
  // The task close the core performs (closeTask in kata-core): through the settlement's throttle, pended anew when Kata throttles it again. The real path is tested once, in delegates-assignment.
  const closeOrPend = async (pending: TaskClose) => {
    performed.push(pending.task.ref);
    try { await settlement.close(NO_JOB, ["close", pending.task.ref, "--done", "--message", message, "--evidence", EVIDENCE[0]], pending.cwd); }
    catch (error) { settlement.pendTaskClose(pending.task, pending.to, pending.change, pending.cwd, pending.parent); throw error; }
  };
  const settlement = settlementOver({
    held, runKata,
    clock: () => now,
    timer: (fire, ms) => { delays.push(ms); timers.add(fire); return () => { timers.delete(fire); }; },
    due: () => { due++; },
    delegatesRunning: () => options.running?.() ?? false,
    itemsOpen: ticket => itemsOpen.has(ticket),
    performTask: (_job, pending) => handlers.task(pending),
    performTicket: (_job, ticket) => handlers.ticket(ticket),
    performHeld: async (_job, ref) => { performed.push(ref); await closeDone(ref); },
    flag: async (_job, ref, _cwd, error) => { flagged.push({ ref, error }); },
    dropped: (ref, reason) => { dropped.push([ref, reason]); },
    ticketDropped: (_job, ticket, _pending, reason) => handlers.ticketDropped(ticket, reason),
  });
  return { settlement, held, timers, delays, calls, flagged, dropped, performed, handlers, itemsOpen, closeOrPend,
    advance: (ms: number) => { now += ms; }, dueCount: () => due,
    fire: () => { for (const fire of [...timers]) { timers.delete(fire); fire(); } } };
}

test("a throttled task close waits out the retry window, then runs once and leaves the snapshot", async () => {
  const child = await create("Throttled task");
  const s = build();
  expect(s.settlement.pendTaskClose(await taskOf(child), "completed", change, cwd)).toContain(retryNote);
  expect(s.timers.size).toBe(1);
  expectArmedFor(s.delays[0], LIMITS.retryMs);
  expect(s.settlement.snapshot().retries.map(([ref]) => ref)).toEqual([child]);
  s.advance(LIMITS.retryMs - 1);
  await s.settlement.drain(NO_JOB);
  expect(s.performed).toEqual([]);
  s.advance(1);
  await s.settlement.drain(NO_JOB);
  expect(s.performed).toEqual([child]);
  expect((await show(child)).issue.status).toBe("closed");
  expect(s.settlement.snapshot().retries).toEqual([]);
});

test("the timer wakes the core, and a close that is throttled again is pending anew, never failed", async () => {
  const child = await create("Rethrottled task");
  const s = build({ fail: args => args[0] === "close" ? throttled() : undefined });
  s.handlers.task = s.closeOrPend;
  s.settlement.pendTaskClose(await taskOf(child), "completed", change, cwd);
  s.fire();
  expect(s.dueCount()).toBe(1);
  for (let i = 0; i < MAX_FAILURES + 1; i++) { s.advance(LIMITS.retryMaxMs + 1); await s.settlement.drain(NO_JOB); }
  expect(s.performed).toHaveLength(MAX_FAILURES + 1);
  expect(s.timers.size).toBe(1);
  expect(s.flagged).toEqual([]);
  expect(s.settlement.snapshot().retries.map(([ref]) => ref)).toEqual([child]);
});

test("a throttled close is retried with --dry, backs off by doubling, and the real close runs once the dry run passes", async () => {
  const child = await create("Backoff task");
  let elapsed = 0;
  const s = build({ fail: args => args[0] === "close" && elapsed < 400_000 ? throttled() : undefined });
  const advance = (ms: number) => { elapsed += ms; s.advance(ms); };
  s.handlers.task = s.closeOrPend;
  const task = await taskOf(child);
  const pendingWait = () => s.settlement.snapshot().retries[0][1].at - (1_000_000 + elapsed);
  // The first refusal comes from the close the model asked for; each drain after it is a retry.
  await s.handlers.task({ task, to: "completed", change, cwd, at: 0 }).catch(() => {});
  const waits = [pendingWait()];
  for (let i = 0; i < 2; i++) { advance(waits[i] + 1); await s.settlement.drain(NO_JOB); waits.push(pendingWait()); }
  expect(waits).toEqual([LIMITS.retryMs, 2 * LIMITS.retryMs, 4 * LIMITS.retryMs]);
  advance(waits[2] + 1); await s.settlement.drain(NO_JOB);
  const closes = s.calls.filter(args => args[0] === "close");
  expect(closes.filter(args => args.includes("--dry"))).toHaveLength(3);
  expect(closes.filter(args => !args.includes("--dry"))).toHaveLength(2);
  expect(closes.at(-1)).not.toContain("--dry");
  expect((await show(child)).issue.status).toBe("closed");
  expect(s.settlement.snapshot().retries).toEqual([]);
});

test("the wait stops doubling at the cap", async () => {
  const child = await create("Capped task");
  const s = build({ fail: args => args[0] === "close" ? throttled() : undefined });
  const task = await taskOf(child);
  const args = ["close", child, "--done", "--message", message, "--evidence", EVIDENCE[0]];
  const waits: number[] = [];
  for (let i = 0; i < 8; i++) {
    await s.settlement.close(NO_JOB, args, cwd).catch(() => {});
    s.settlement.pendTaskClose(task, "completed", change, cwd);
    waits.push(s.settlement.snapshot().retries[0][1].at - 1_000_000 - i * (LIMITS.retryMaxMs + 1));
    s.advance(LIMITS.retryMaxMs + 1);
  }
  expect(waits[0]).toBe(LIMITS.retryMs);
  for (let i = 1; i < waits.length; i++) expect(waits[i]).toBe(Math.min(2 * waits[i - 1]!, LIMITS.retryMaxMs));
  expect(waits.at(-1)).toBe(LIMITS.retryMaxMs);
  expect(waits.indexOf(LIMITS.retryMaxMs)).toBeLessThan(waits.length - 1);
});

test("after one sibling is refused in a drain, the parent's other children wait for the next drain", async () => {
  const parent = await create("Plan");
  const first = await create("First", { parent }), second = await create("Second", { parent });
  const s = build({ fail: args => args[0] === "close" ? throttled() : undefined });
  s.handlers.task = s.closeOrPend;
  s.settlement.pendTaskClose(await taskOf(first), "completed", change, cwd, parent);
  s.settlement.pendTaskClose(await taskOf(second), "completed", change, cwd, parent);
  s.advance(LIMITS.retryMs + 1);
  await s.settlement.drain(NO_JOB);
  expect(s.performed).toEqual([first]);
});

test("a pending close that Kata no longer needs is dropped without running", async () => {
  const child = await create("Closed elsewhere");
  const s = build();
  s.settlement.pendTaskClose(await taskOf(child), "completed", change, cwd);
  await closeDone(child);
  s.advance(LIMITS.retryMs + 1);
  await s.settlement.drain(NO_JOB);
  expect(s.performed).toEqual([]);
  expect(s.settlement.snapshot().retries).toEqual([]);
});

test("cancelling a removal drops a pending removal and leaves a pending completion", async () => {
  const s = build();
  const fake = (ref: string) => ({ ref, content: "A task", phase: "Phase", status: "in_progress" as const, revision: 1 });
  s.settlement.pendTaskClose(fake("a#aaaa"), "abandoned", { remove: true }, cwd);
  s.settlement.pendTaskClose(fake("a#bbbb"), "completed", change, cwd);
  s.settlement.cancelRemoval("a#aaaa");
  s.settlement.cancelRemoval("a#bbbb");
  expect([s.settlement.hasTaskClose("a#aaaa"), s.settlement.hasTaskClose("a#bbbb")]).toEqual([false, true]);
});

test("a close is never dropped for the drains Kata was unreachable, and completes once it returns", async () => {
  const child = await create("Outage task");
  let down = true;
  const outage = new KataError("daemon unavailable", { exit: 7, code: "daemon_unavailable" });
  const s = build({ fail: args => down && args[0] === "show" ? outage : undefined });
  s.settlement.pendTaskClose(await taskOf(child), "completed", change, cwd);
  for (let i = 0; i < MAX_FAILURES + 2; i++) { s.advance(LIMITS.retryMs + 1); await s.settlement.drain(NO_JOB); }
  expect(s.flagged).toEqual([]);
  expect(s.settlement.snapshot().retries.map(([ref]) => ref)).toEqual([child]);
  down = false;
  s.advance(LIMITS.retryMs + 1);
  await s.settlement.drain(NO_JOB);
  expect(s.performed).toEqual([child]);
  expect((await show(child)).issue.status).toBe("closed");
});

test("a pending close that fails for another reason is retried on three drains, then dropped and flagged", async () => {
  const child = await create("Failing task");
  const s = build();
  const refusal = Object.assign(new Error("kata close failed"), { code: "validation" });
  s.handlers.task = async pending => { s.performed.push(pending.task.ref); throw refusal; };
  s.settlement.pendTaskClose(await taskOf(child), "completed", change, cwd);
  for (let i = 1; i < MAX_FAILURES; i++) {
    s.advance(LIMITS.retryMs + 1);
    await s.settlement.drain(NO_JOB);
    expect(s.flagged).toEqual([]);
    expect(s.settlement.hasTaskClose(child)).toBe(true);
  }
  s.advance(LIMITS.retryMs + 1);
  await s.settlement.drain(NO_JOB);
  expect(s.performed).toHaveLength(MAX_FAILURES);
  expect(s.flagged).toEqual([{ ref: child, error: refusal }]);
  expect(s.settlement.snapshot().retries).toEqual([]);
  s.advance(LIMITS.retryMs + 1);
  await s.settlement.drain(NO_JOB);
  expect(s.performed).toHaveLength(MAX_FAILURES);
});

test("the failure count of an owed close survives a restart", async () => {
  const child = await create("Failing across restarts");
  const refusal = Object.assign(new Error("kata close failed"), { code: "validation" });
  const fail = async () => { throw refusal; };
  let s = build();
  s.settlement.pendTaskClose(await taskOf(child), "completed", change, cwd);
  for (let i = 0; i < MAX_FAILURES; i++) {
    expect(s.flagged).toEqual([]);
    const saved = s.settlement.snapshot();
    s = build();
    s.settlement.restore(saved);
    s.handlers.task = fail;
    s.advance(LIMITS.retryMs + 1);
    await s.settlement.drain(NO_JOB);
  }
  expect(s.flagged).toEqual([{ ref: child, error: refusal }]);
});

test("a delayed ticket close still backing off when another lands keeps the retry timer", async () => {
  const first = await create("Early ticket"), second = await create("Late ticket");
  let refuse = true;
  const s = build({ fail: args => args[0] === "close" && refuse ? throttled() : undefined });
  const delay = async (ticket: string) => {
    await expect(s.settlement.close(NO_JOB, ["close", ticket, "--done", "--message", message, "--evidence", EVIDENCE[0]], cwd)).rejects.toThrow();
    s.settlement.pendTicketClose(ticket, request, cwd);
  };
  await delay(first);
  s.advance(LIMITS.retryMs / 2);
  await delay(second);
  refuse = false;
  s.handlers.ticket = async ticket => { s.performed.push(ticket); await s.settlement.close(NO_JOB, ["close", ticket, "--done", "--message", message, "--evidence", EVIDENCE[0]], cwd); };
  s.advance(LIMITS.retryMs / 2 + 1);
  s.fire();
  await s.settlement.drain(NO_JOB);
  expect(s.performed).toEqual([first]);
  expect(s.timers.size).toBe(1);
});

test("a held close that was cancelled starts its failure count over", async () => {
  const ticket = await create("Held again");
  const s = build();
  const refusal = Object.assign(new Error("kata close failed"), { code: "validation" });
  const hold = async () => s.held.hold(ticket, cwd, { args: ["close", ticket, "--done"], holder: "lead", mark: s.held.markOf((await show(ticket)).issue) });
  const failing = build({ fail: args => args[0] === "show" ? refusal : undefined });
  await hold();
  const fail = async () => { failing.settlement.restore(s.settlement.snapshot()); await failing.settlement.drain(NO_JOB); s.settlement.restore(failing.settlement.snapshot()); };
  for (let i = 1; i < MAX_FAILURES; i++) await fail();
  s.held.cancel(ticket);
  await hold();
  await fail();
  expect(failing.flagged).toEqual([]);
  expect(failing.held.has(ticket)).toBe(true);
});

test("a ticket close given up on stays owed until its done comment is posted", async () => {
  const ticket = await create("Unposted give-up");
  const s = build();
  let down = true;
  s.handlers.ticket = async () => { throw Object.assign(new Error("kata close failed"), { code: "validation" }); };
  s.handlers.ticketDropped = async (ref, reason) => { if (down) throw new Error("comment failed"); s.dropped.push([ref, reason]); };
  s.settlement.pendTicketClose(ticket, request, cwd);
  for (let i = 0; i < MAX_FAILURES; i++) await s.settlement.drain(NO_JOB);
  expect(s.settlement.owesClose()).toBe(true);
  expect(s.flagged).toEqual([]);
  down = false;
  await s.settlement.drain(NO_JOB);
  expect(s.dropped).toEqual([[ticket, "Kata kept refusing it"]]);
  expect(s.settlement.owesClose()).toBe(false);
  expect(s.flagged.map(f => f.ref)).toEqual([ticket]);
});

// `content_revision` is what tells an edit of the text from a metadata write.
test.skipIf(!testKataMeets("0.28.0"))("a delayed task or ticket close whose issue text changed is dropped, and said once", async () => {
  const child = await create("Edited task"), ticket = await create("Edited ticket");
  const contentOf = async (ref: string) => (await show(ref)).issue.content_revision;
  const s = build();
  s.settlement.pendTaskClose({ ...await taskOf(child), contentRevision: await contentOf(child) }, "completed", change, cwd);
  s.settlement.pendTicketClose(ticket, { ...request, contentRevision: await contentOf(ticket) }, cwd);
  for (const ref of [child, ticket]) await kata(["edit", ref, "--body", "The requirement changed."]);
  s.advance(LIMITS.retryMs + 1);
  await s.settlement.drain(NO_JOB);
  await s.settlement.drain(NO_JOB);
  expect(s.performed).toEqual([]);
  expect(s.dropped).toEqual([[child, "its title or body changed"], [ticket, "its title or body changed"]]);
  expect(s.settlement.owesClose()).toBe(false);
});

test("a ticket close waits for its open children, retried at each drain with no timer", async () => {
  const ticket = await create("Umbrella");
  const child = await create("Blocking child", { parent: ticket });
  const s = build();
  s.settlement.pendTicketClose(ticket, request, cwd);
  await s.settlement.drain(NO_JOB);
  expect(s.performed).toEqual([]);
  expect(s.timers.size).toBe(0);
  await closeDone(child);
  await s.settlement.drain(NO_JOB);
  expect(s.performed).toEqual([ticket]);
  expect((await show(ticket)).issue.status).toBe("closed");
  expect(s.settlement.snapshot().pendingCloses).toBeUndefined();
});

test("a held close rebased to the values its holder's hand back wrote lands on the item as it now stands, with no read of it", async () => {
  const ticket = await create("Handed back");
  const s = build();
  const held = { args: ["close", ticket, "--done"], holder: "agent-1", mark: { status: "in_progress", teammate: "agent-mate", agent: s.held.identityMark([]) } };
  s.held.hold(ticket, cwd, held);
  expect(s.held.heldBy(ticket)).toBe("agent-1");
  s.held.rebase(ticket, { status: "", teammate: "" });
  await s.settlement.drain(NO_JOB);
  expect(s.performed).toEqual([ticket]);
  const other = await create("Handed back, not rebased");
  s.held.hold(other, cwd, { ...held, args: ["close", other, "--done"] });
  await s.settlement.drain(NO_JOB);
  expect(s.performed).toEqual([ticket]);
  expect(s.held.heldBy(other)).toBeUndefined();
});

test("a held ticket close is abandoned when a session item for the ticket is open again", async () => {
  const ticket = await create("Reopened work");
  const s = build();
  s.settlement.pendTicketClose(ticket, request, cwd);
  s.itemsOpen.add(ticket);
  await s.settlement.drain(NO_JOB);
  expect(s.performed).toEqual([]);
  expect(s.settlement.snapshot().pendingCloses).toBeUndefined();
});

test("a held ticket close that keeps failing is dropped and flagged after three drains", async () => {
  const ticket = await create("Unclosable umbrella");
  const s = build();
  const refusal = Object.assign(new Error("kata close failed"), { code: "validation" });
  s.handlers.ticket = async () => { throw refusal; };
  s.settlement.pendTicketClose(ticket, request, cwd);
  for (let i = 0; i < MAX_FAILURES; i++) await s.settlement.drain(NO_JOB);
  expect(s.flagged).toEqual([{ ref: ticket, error: refusal }]);
  expect(s.settlement.snapshot().pendingCloses).toBeUndefined();
});

test("an automatic parent closes once every child is closed with evidence", async () => {
  const parent = await create("Plan", { auto: true });
  const child = await create("Only task", { parent });
  const s = build();
  s.settlement.addAutoParent({ parent, workspace: cwd, sessionId: SESSION, auto: true });
  await s.settlement.drain(NO_JOB);
  expect((await show(parent)).issue.status).toBe("open");
  await closeDone(child);
  await s.settlement.drain(NO_JOB);
  expect((await show(parent)).issue.status).toBe("closed");
});

test("an automatic parent whose auto mark never landed is closed by the audit while the binding holds it as automatic", async () => {
  const parent = await create("Plan");
  await kata(["meta", "set", parent, PARENT.session, JSON.stringify(SESSION), "--json-value"]);
  const child = await create("Only task", { parent });
  await closeDone(child);
  const s = build();
  s.settlement.addAutoParent({ parent, workspace: cwd, sessionId: SESSION, auto: true });
  await s.settlement.drain(NO_JOB);
  expect((await show(parent)).issue.status).toBe("closed");
});

test("an unmarked parent the binding does not hold as automatic is left open", async () => {
  const parent = await create("Plan");
  await kata(["meta", "set", parent, PARENT.session, JSON.stringify(SESSION), "--json-value"]);
  const child = await create("Only task", { parent });
  await closeDone(child);
  const s = build();
  s.settlement.addAutoParent({ parent, workspace: cwd, sessionId: SESSION, auto: false });
  await s.settlement.drain(NO_JOB);
  expect((await show(parent)).issue.status).toBe("open");
});

test("a pended close due sooner than the armed timer arms the timer again for it", async () => {
  const slow = await create("Backed off task"), soon = await create("Fresh task");
  const s = build({ fail: args => args[0] === "close" && args[1] === slow ? throttled() : undefined });
  const task = await taskOf(slow);
  for (let i = 0; i < 2; i++) {
    await s.settlement.close(NO_JOB, ["close", slow, "--done", "--message", message, "--evidence", EVIDENCE[0]], cwd).catch(() => {});
    s.advance(LIMITS.retryMaxMs + 1);
  }
  await s.settlement.close(NO_JOB, ["close", slow, "--done", "--message", message, "--evidence", EVIDENCE[0]], cwd).catch(() => {});
  // Each refusal armed the timer itself; it fires here, so what follows arms a new one.
  s.fire(); s.delays.length = 0;
  s.settlement.pendTaskClose(task, "completed", change, cwd);
  expect(s.delays).toHaveLength(1);
  expectArmedFor(s.delays[0], 4 * LIMITS.retryMs);
  s.settlement.pendTaskClose(await taskOf(soon), "completed", change, cwd);
  expect(s.delays).toHaveLength(2);
  expectArmedFor(s.delays[1], LIMITS.retryMs);
  expect(s.timers.size).toBe(1);
});

test("a restored snapshot keeps each ref's backoff: no call inside the wait, a --dry probe first after it, and the wait goes on doubling", async () => {
  const child = await create("Restored backoff");
  const args = ["close", child, "--done", "--message", message, "--evidence", EVIDENCE[0]];
  const before = build({ fail: a => a[0] === "close" ? throttled() : undefined });
  await before.settlement.close(NO_JOB, args, cwd).catch(() => {});
  before.settlement.pendTaskClose(await taskOf(child), "completed", change, cwd);
  const saved = JSON.parse(JSON.stringify(before.settlement.snapshot()));
  expect(saved.throttled).toEqual([[child, { count: 1, until: 1_000_000 + LIMITS.retryMs }]]);
  const after = build({ fail: a => a[0] === "close" && a.includes("--dry") ? throttled() : undefined });
  after.settlement.restore(saved);
  expect(after.timers.size).toBe(1);
  await expect(after.settlement.close(NO_JOB, args, cwd)).rejects.toThrow();
  expect(after.calls).toEqual([]);
  after.advance(LIMITS.retryMs + 1);
  await after.settlement.close(NO_JOB, args, cwd).catch(() => {});
  expect(after.calls.map(call => call.includes("--dry"))).toEqual([true]);
  expect(after.settlement.snapshot().throttled).toEqual([[child, { count: 2, until: 1_000_000 + LIMITS.retryMs + 1 + 2 * LIMITS.retryMs }]]);
  expect((await show(child)).issue.status).toBe("open");
});

test("a backoff is neither saved nor armed for a ref whose close nobody owes any more", async () => {
  const child = await create("Closed by someone else");
  const s = build({ fail: args => args[0] === "close" ? throttled() : undefined });
  await s.settlement.close(NO_JOB, ["close", child, "--done", "--message", message, "--evidence", EVIDENCE[0]], cwd).catch(() => {});
  expect(s.settlement.snapshot().throttled).toBeUndefined();
  s.settlement.pendTaskClose(await taskOf(child), "completed", change, cwd);
  expect(s.settlement.snapshot().throttled).toHaveLength(1);
  await closeDone(child);
  s.advance(LIMITS.retryMs + 1);
  await s.settlement.drain(NO_JOB);
  expect(s.settlement.snapshot().throttled).toBeUndefined();
  const after = build();
  after.settlement.restore(s.settlement.snapshot());
  expect(after.timers.size).toBe(0);
});

test("a superseded child leaves the parent's done close to its other children's evidence", async () => {
  const parent = await create("Plan", { auto: true });
  const other = await create("Replacement", { parent });
  await closeDone(other);
  const old = await create("Replaced task", { parent });
  await kata(["close", old, "--superseded-by", other, "--message", "Replaced by the other task."]);
  const s = build();
  s.settlement.addAutoParent({ parent, workspace: cwd, sessionId: SESSION, auto: true });
  await s.settlement.drain(NO_JOB);
  expect((await show(parent)).issue.closed_reason).toBe("done");
  const [close] = await closesOf(parent);
  expect(close.payload.evidence.map((e: any) => e.type)).toEqual(["test"]);
  expect(await labels(parent)).not.toContain("needs-review");
});

test("a parent of only audit-no-change children closes as an audit and keeps their reviewed paths", async () => {
  const parent = await create("Plan", { auto: true });
  for (const title of ["First audit", "Second audit"]) {
    await kata(["close", await create(title, { parent }), "--audit-no-change", "--message", message, "--evidence", "no-change-audit:nothing to change", "--reviewed", "core/a.ts"]);
  }
  const s = build();
  s.settlement.addAutoParent({ parent, workspace: cwd, sessionId: SESSION, auto: true });
  await s.settlement.drain(NO_JOB);
  expect((await show(parent)).issue.closed_reason).toBe("audit-no-change");
  const [close] = await closesOf(parent);
  expect(close.payload.evidence.map((e: any) => e.type).sort()).toEqual(["no-change-audit", "reviewed-paths"]);
  expect(await labels(parent)).not.toContain("needs-review");
});

test("a running delegate pauses only the automatic-parent audit", async () => {
  const parent = await create("Plan", { auto: true });
  await closeDone(await create("Delegated task", { parent }));
  const other = await create("Throttled elsewhere");
  let running = true;
  const s = build({ running: () => running });
  s.settlement.addAutoParent({ parent, workspace: cwd, sessionId: SESSION, auto: true });
  s.settlement.pendTaskClose(await taskOf(other), "completed", change, cwd);
  s.advance(LIMITS.retryMs + 1);
  await s.settlement.drain(NO_JOB);
  expect(s.performed).toEqual([other]);
  expect((await show(parent)).issue.status).toBe("open");
  running = false;
  await s.settlement.drain(NO_JOB);
  expect((await show(parent)).issue.status).toBe("closed");
});

test("a throttled automatic-parent close is not flagged and arms the timer", async () => {
  const parent = await create("Plan", { auto: true });
  await closeDone(await create("Only task", { parent }));
  const s = build({ fail: args => args[0] === "close" && args.includes(parent) ? throttled() : undefined });
  s.settlement.addAutoParent({ parent, workspace: cwd, sessionId: SESSION, auto: true });
  await s.settlement.drain(NO_JOB);
  expect(s.timers.size).toBe(1);
  expect(await labels(parent)).not.toContain("needs-review");
  expect((await show(parent)).issue.status).toBe("open");
});

test("a parent flagged for missing evidence is audited again only when its revision or children change", async () => {
  const parent = await create("Plan", { auto: true });
  await closeWontfix(await create("Retired task", { parent }));
  const s = build();
  s.settlement.addAutoParent({ parent, workspace: cwd, sessionId: SESSION, auto: true });
  const labelCalls = () => s.calls.filter(args => args[0] === "label").length;
  await s.settlement.drain(NO_JOB);
  expect(await labels(parent)).toContain("needs-review");
  expect(labelCalls()).toBe(1);
  await s.settlement.drain(NO_JOB);
  await s.settlement.drain(NO_JOB);
  expect(labelCalls()).toBe(1);
  await kata(["meta", "set", parent, "reviewer", "someone"]);
  await s.settlement.drain(NO_JOB);
  expect(labelCalls()).toBe(2);
  await s.settlement.drain(NO_JOB);
  expect(labelCalls()).toBe(2);
  await closeWontfix(await create("Another retired task", { parent }));
  await s.settlement.drain(NO_JOB);
  expect(labelCalls()).toBe(3);
});

test("a parent flagged because its close was refused is audited again only when its revision or children change", async () => {
  const parent = await create("Plan", { auto: true });
  await closeDone(await create("Finished task", { parent }));
  const refusal = Object.assign(new Error("kata close failed"), { code: "validation" });
  const s = build({ fail: args => args[0] === "close" && args.includes(parent) ? refusal : undefined });
  s.settlement.addAutoParent({ parent, workspace: cwd, sessionId: SESSION, auto: true });
  const audits = () => s.calls.filter(args => args[0] === "audit" || args[0] === "label").length;
  await s.settlement.drain(NO_JOB);
  expect(await labels(parent)).toContain("needs-review");
  const after = audits();
  expect(after).toBeGreaterThan(0);
  await s.settlement.drain(NO_JOB);
  await s.settlement.drain(NO_JOB);
  expect(audits()).toBe(after);
  await closeDone(await create("Later task", { parent }));
  await s.settlement.drain(NO_JOB);
  expect(audits()).toBeGreaterThan(after);
});

test("restore clears the verdict memory, so a session start audits a flagged parent once more", async () => {
  const parent = await create("Plan", { auto: true });
  await closeWontfix(await create("Retired task", { parent }));
  const s = build();
  s.settlement.addAutoParent({ parent, workspace: cwd, sessionId: SESSION, auto: true });
  const labelCalls = () => s.calls.filter(args => args[0] === "label").length;
  await s.settlement.drain(NO_JOB);
  await s.settlement.drain(NO_JOB);
  expect(labelCalls()).toBe(1);
  s.settlement.restore(s.settlement.snapshot());
  await s.settlement.drain(NO_JOB);
  expect(labelCalls()).toBe(2);
});

test("a snapshot restores the three kinds of close and re-arms the timer; restoring nothing clears them", async () => {
  const child = await create("Saved task"), ticket = await create("Saved umbrella"), parent = await create("Saved plan", { auto: true });
  const first = build();
  first.settlement.pendTaskClose(await taskOf(child), "completed", change, cwd);
  first.settlement.pendTicketClose(ticket, request, cwd);
  first.settlement.addAutoParent({ parent, workspace: cwd, sessionId: SESSION, auto: true });
  const saved = JSON.parse(JSON.stringify(first.settlement.snapshot()));

  const second = build();
  second.settlement.restore(saved);
  expect(second.timers.size).toBe(1);
  expect(JSON.parse(JSON.stringify(second.settlement.snapshot()))).toEqual(saved);
  second.settlement.restore(undefined);
  expect(second.timers.size).toBe(0);
  expect(second.settlement.snapshot()).toEqual({ autoParents: [], retries: [] });
});

test("an automatic parent follows a rehomed ref and can be dropped", async () => {
  const parent = await create("Plan", { auto: true });
  await closeDone(await create("Only task", { parent }));
  const s = build();
  s.settlement.addAutoParent({ parent: "old#aaaa", workspace: cwd, sessionId: SESSION, auto: true });
  s.settlement.renamePlan(ref => ref === "old#aaaa" ? parent : ref);
  expect(s.settlement.snapshot().autoParents.map(b => b.parent)).toEqual([parent]);
  await s.settlement.drain(NO_JOB);
  expect((await show(parent)).issue.status).toBe("closed");
  s.settlement.dropAutoParent(parent);
  expect(s.settlement.snapshot().autoParents).toEqual([]);
});

test("closes owed and held under a renamed project's old refs follow the new ones", () => {
  const s = build();
  const task = { ref: "old#aaaa", content: "A task", phase: "Phase", status: "in_progress" as const, revision: 1 };
  s.settlement.pendTaskClose(task, "completed", change, cwd, "old#pppp");
  s.settlement.pendTicketClose("old#tttt", request, cwd);
  s.held.hold("old#hhhh", cwd, { args: ["close", "old#hhhh", "--done"], holder: "lead", mark: { status: "", teammate: "", agent: "" } });
  s.settlement.renamePlan(ref => ref.replace(/^old#/, "new#"));
  const saved = s.settlement.snapshot();
  expect(saved.retries.map(([ref, pending]) => [ref, pending.task.ref, pending.parent])).toEqual([["new#aaaa", "new#aaaa", "new#pppp"]]);
  expect(saved.pendingCloses?.map(([ref]) => ref)).toEqual(["new#tttt"]);
  expect(s.held.entries().map(([ref, held]) => [ref, held.args[1]])).toEqual([["new#hhhh", "new#hhhh"]]);
});
