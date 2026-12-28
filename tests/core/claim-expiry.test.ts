import { afterEach, expect, setSystemTime, test } from "bun:test";
import { EVIDENCE, MESSAGE, planOf, poll } from "../support/kata-fixture";
import { kataMcp } from "../support/mcp-fixture";
import { LIMITS } from "../../core/limits";
import { delegatesFixture } from "./delegates-fixture";

// `KATA_KEEP_CLAIM_EXPIRY=1` leaves a timed claim's deadline alone, and a ticket whose claim lapsed is left to whoever takes it next.
// Kata's shortest TTL is one minute and its sweep runs every 30 s with no way to change either, so only one test waits for a real expiry
// (Kata lets the next claimant take an assignment once its deadline passed, swept or not). The others move the plugin's clock, or write the
// state the sweep leaves.
const { kata, run, cwd, binary, env, show, lead, ticketRef, sweptClaim, childRef, closeByDelegate, fault, LEAD } = delegatesFixture();
type Lead = ReturnType<typeof lead>;

// A shared switch with no host option: the core reads it from the process, not from the host's settings.
const KEEP = "KATA_KEEP_CLAIM_EXPIRY";
const IDLE_MS = 10_000;
const HOUR = 3_600_000;
// The actor of the lead is the store's (`lead-actor`); this one is the next worker's.
const NEXT = { KATA_AUTHOR: "actor-b" };
const CLAIM_AGAIN = /claim[^\n]*\bagain\b|\bagain\b[^\n]*claim|re-?claim/i;

afterEach(() => { setSystemTime(); delete process.env[KEEP]; delete process.env.KATA_REF; });

function worker(keep = true) {
  if (keep) process.env[KEEP] = "1";
  else delete process.env[KEEP];
  return lead();
}
async function resume(a: Lead) {
  const b = lead({ entries: a.entries, id: a.id });
  await b.core.session.start(b.ctx);
  return b;
}
const idle = (a: Lead) => a.core.tools.idle(IDLE_MS);
const op = (a: Lead, name: string, params: Record<string, unknown>) => a.core.todo.apply(a.ctx, name, params);
async function ok(a: Lead, name: string, params: Record<string, unknown>) {
  const result = await op(a, name, params);
  expect(result.failed, result.text).toBeFalsy();
  return result;
}
const done = (a: Lead, task: string) => op(a, "done", { task, message: MESSAGE, evidence: EVIDENCE });

/** The lead's `kata claim --ttl`, run in Kata with the teammate mark the plugin's own writes give an issue it holds. `see` hands the command and its output to the plugin, as the host's tool result does. */
async function claim(ref: string, ttl = "2h") {
  const out = await run(["claim", ref, "--ttl", ttl, "--agent"], cwd);
  expect(out.code, out.stderr).toBe(0);
  await kata(["meta", "set", ref, "teammate", LEAD, "--json"]);
  return async (a: Lead) => {
    await a.core.tools.result(a.ctx, { shell: { command: `kata claim ${ref} --ttl ${ttl} --agent` }, content: out.stdout, isError: false, details: { exitCode: 0 } });
    await idle(a);
  };
}
const deadline = async (ref: string): Promise<string | undefined> => (await show(ref)).issue.assignment_expires_on;

/** Everything Kata holds about an issue: what `show` answers and every event written to it. */
async function record(ref: string) {
  const view = await show(ref), events: unknown[] = [];
  for (let after = 0;;) {
    const page = await kata(["events", "--after", String(after), "--limit", "500", "--json"]);
    events.push(...page.events.filter((event: { issue_short_id?: string }) => event.issue_short_id === view.issue.short_id));
    if (page.events.length < 500) return { view, events };
    after = page.next_after_id;
  }
}
const claimAgainLines = (lines: readonly string[]) => lines.flatMap(text => text.split("\n")).filter(line => CLAIM_AGAIN.test(line));

type Child = { uid: string; owner?: string; revision: number; updated_at: string; metadata: Record<string, unknown> };

async function expectRefused(a: Lead, ref: string, name: string, params: Record<string, unknown>) {
  const before = await record(ref);
  const result = await op(a, name, params);
  await idle(a);
  expect(result.failed, `${name} was not refused: ${result.text}`).toBeTruthy();
  expect(claimAgainLines([result.text]), `${name}: ${result.text}`).toHaveLength(1);
  expect(await record(ref), `${name} wrote to ${ref}`).toEqual(before);
}

test("with the option off, a timed claim the plugin sees loses its deadline", async () => {
  const ticket = await ticketRef("Timed, option off");
  const a = worker(false); await a.view();
  const see = await claim(ticket);
  expect(await deadline(ticket)).toBeDefined();
  await see(a);
  expect(await deadline(ticket)).toBeUndefined();
});

test("a timed claim keeps its deadline through the plan's work, and a renewal keeps the new one", async () => {
  const ticket = await ticketRef("Timed and renewed");
  const a = worker(); await a.view();
  const see = await claim(ticket);
  const first = await deadline(ticket);
  await see(a);
  expect(await deadline(ticket)).toBe(first!);
  await ok(a, "init", { items: ["First step", "Second step"] });
  await ok(a, "start", { task: "First step" });
  expect(await deadline(ticket)).toBe(first!);

  const renew = await claim(ticket, "4h");
  const renewed = await deadline(ticket);
  expect(Date.parse(renewed!)).toBeGreaterThan(Date.parse(first!));
  await renew(a);
  expect(await deadline(ticket)).toBe(renewed!);
  // Past the first deadline and inside the renewed one the ticket is still this worker's.
  setSystemTime(new Date(Date.parse(first!) + HOUR));
  await ok(a, "append", { items: ["Third step"] });
  await idle(a);
  expect(await deadline(ticket)).toBe(renewed!);
});

test("a claim seen late keeps its deadline, and so does a resume", async () => {
  const ticket = await ticketRef("Seen late");
  const a = worker(); await a.view();
  const see = await claim(ticket);
  const claimed = await deadline(ticket);
  setSystemTime(new Date(Date.parse(claimed!) - HOUR / 2));
  await see(a);
  expect(await deadline(ticket)).toBe(claimed!);
  await ok(a, "init", { items: ["First step"] });
  const b = await resume(a);
  await b.view();
  await ok(b, "start", { task: "First step" });
  await idle(b);
  expect(await deadline(ticket)).toBe(claimed!);
});

for (const [when, lapse] of [
  ["after its deadline", async (_ticket: string, until: string) => { setSystemTime(new Date(Date.parse(until) + 1000)); }],
  ["once another actor owns the ticket", async (ticket: string) => { await kata(["claim", ticket, "--force", "--ttl", "2h", "--json"], undefined, NEXT); }],
] as const) test(`a claim seen only ${when} is not adopted: nothing is written and the lead is told to claim again`, async () => {
  const ticket = await ticketRef(`Seen ${when}`);
  const a = worker(); await a.view();
  const see = await claim(ticket);
  await lapse(ticket, (await deadline(ticket))!);
  const before = await record(ticket);
  await see(a);
  const unbound = a.core.tools.unboundClaim(a.ctx) ?? "";
  const view = await a.view();
  await idle(a);
  expect(await record(ticket)).toEqual(before);
  expect(view.view?.parent).not.toBe(ticket);
  expect(claimAgainLines([unbound, view.text]), `${unbound}\n${view.text}`).toHaveLength(1);
});

// The requester's case. Kata 0.28.0 has no checklist, so the ticked step is a child task of the ticket.
test("a dead worker's timed claim expires, the next actor takes the ticket with the step still done, and the dead one's resume changes nothing", async () => {
  const ticket = await ticketRef("Requester's case");
  const a = worker(); await a.view();
  const see = await claim(ticket, "1m");
  const until = (await deadline(ticket))!;
  await see(a);
  await ok(a, "init", { items: ["First step", "Second step"] });
  expect((await done(a, "First step")).failed).toBeFalsy();
  await idle(a);
  expect(await deadline(ticket), "the deadline was dropped, so the claim never expires").toBe(until);
  // `a` dies here: no stop, no end hook.
  await poll(() => Date.now(), now => now > Date.parse(until), 90_000);
  const taken = await run(["claim", ticket, "--if-unowned", "--ttl", "1h", "--json"], cwd, undefined, NEXT);
  expect(taken.code, taken.stderr).toBe(0);
  const inherited = await show(ticket);
  expect(inherited.issue.owner).toBe("actor-b");
  expect(inherited.children.find((child: { title: string }) => child.title === "First step")?.status).toBe("closed");

  const before = await record(ticket);
  const b = await resume(a);
  await b.view();
  await b.core.session.stop(b.ctx, []);
  await b.core.session.shutdown(b.ctx);
  await idle(b);
  // The ticket stays as it was. A's own open step goes on as before, so A's session end releases its mark there and nothing else.
  const after = await record(ticket), expected = structuredClone(before);
  for (const step of expected.view.children as Child[]) {
    const now = (after.view.children as Child[]).find(child => child.uid === step.uid)!;
    if (step.owner !== "lead-actor" || !step.metadata["todo.session"] || now.metadata["todo.session"]) continue;
    delete step.metadata["todo.session"];
    step.revision += 1;
    step.updated_at = now.updated_at;
  }
  expect(after).toEqual(expected);
}, 150_000);

const lapses = [
  ["its deadline passed", async (_ticket: string, until: string) => { setSystemTime(new Date(Date.parse(until) + 1000)); }],
  ["Kata swept it", async (ticket: string) => { await sweptClaim(ticket); }],
  ["another actor took it", async (ticket: string) => { await kata(["claim", ticket, "--force", "--ttl", "2h", "--json"], undefined, NEXT); }],
] as const;

for (const [why, lapse] of lapses) test(`once ${why}, start, done, drop and append on the ticket are refused and write nothing`, async () => {
  const ticket = await ticketRef(`Refused: ${why}`);
  const first = `${ticket}: first pass`, second = `${ticket}: second pass`;
  const a = worker();
  await ok(a, "init", { items: [first, second, "Lead step"] });
  const see = await claim(ticket);
  await see(a);
  const until = (await deadline(ticket))!;
  expect(until, "the deadline was dropped").toBeDefined();
  await lapse(ticket, until);
  await expectRefused(a, ticket, "done", { task: first, message: MESSAGE, evidence: EVIDENCE });
  await expectRefused(a, ticket, "start", { task: second });
  await expectRefused(a, ticket, "drop", { task: second, message: "Not needed after all: the first pass already covers this work." });
  await expectRefused(a, ticket, "append", { items: [`${ticket}: third pass`] });
  // The line the lead is told unasked comes once.
  const told = [...(await a.view()).told, ...(await a.view()).told];
  expect(claimAgainLines(told).length, told.join("\n")).toBeLessThanOrEqual(1);
});

for (const [why, lapse] of lapses) test(`once ${why}, a child with its own owner still closes, while an unowned one is not started and none is added`, async () => {
  const ticket = await ticketRef(`Parent: ${why}`);
  const a = worker(); await a.view();
  const see = await claim(ticket);
  await see(a);
  const until = (await deadline(ticket))!;
  expect(until, "the deadline was dropped").toBeDefined();
  await ok(a, "init", { items: ["Owned step", "Unowned step"] });
  await ok(a, "start", { task: "Owned step" });
  await idle(a);
  const owned = await childRef(ticket, "Owned step"), unowned = await childRef(ticket, "Unowned step");
  expect((await show(owned)).issue.owner).toBe("lead-actor");
  // `init` claims every step of the plan for the lead.
  await kata(["unassign", unowned, "--json"]);
  expect((await show(unowned)).issue.owner).toBeUndefined();
  await lapse(ticket, until);
  const before = await record(ticket);
  const closed = await done(a, "Owned step");
  await idle(a);
  expect(closed.failed, closed.text).toBeFalsy();
  expect((await show(owned)).issue.status).toBe("closed");
  expect((await record(ticket)).events).toEqual(before.events);
  await expectRefused(a, ticket, "start", { task: "Unowned step" });
  expect((await show(unowned)).issue.owner).toBeUndefined();
  await expectRefused(a, ticket, "append", { items: ["Late step"] });
});

/** The lead's done on its ticket item while a child issue of a second agent is open: the ticket's close stays pending. Answers that child. */
async function pendingClose(a: Lead, ticket: string, item: string, TEXT: string): Promise<string> {
  const ITEM = item.slice(ticket.length + 2);
  // Two agents of one run name the item: the first holds the ticket, the second gets a child issue under it, which stays open.
  for (const id of ["w1", "w2"]) {
    await a.delegates.check([TEXT], `${id}-call`, { run: "wf_lapse" });
    await a.delegates.apply(a.started(id, TEXT, { call: `${id}-call`, run: "wf_lapse" }));
  }
  const child = a.delegates.agent("w2")!.ref!;
  expect(child).not.toBe(ticket);
  for (const id of ["w2", "w1"]) {
    await a.delegates.apply({ type: "ranTool", id });
    await a.delegates.apply({ type: "reported", id, text: `${id} finished.` });
    await a.delegates.apply({ type: "exited", id, outcome: "completed" });
  }
  await a.view();
  await idle(a);
  const held = await done(a, ITEM);
  expect(held.failed, held.text).toBeFalsy();
  // The close is pending: the plan counts the item as done while the ticket and the agent's child stay open.
  expect(planOf(held).phases[0]!.tasks[0]!.status).toBe("completed");
  expect((await show(ticket)).issue.status).toBe("open");
  expect((await show(child)).issue.status).toBe("open");
  return child;
}

test("a close pending on a lapsed claim is dropped: the ticket stays open until the worker claims it and asks again", async () => {
  const ticket = await ticketRef("Pending close");
  const ITEM = "Implement parser module", item = `${ticket}: ${ITEM}`, TEXT = `Work "${ITEM}"`;
  const a = worker();
  await ok(a, "init", { items: [item] });
  const see = await claim(ticket);
  await see(a);
  const child = await pendingClose(a, ticket, item, TEXT);

  await sweptClaim(ticket);
  await kata(["claim", ticket, "--if-unowned", "--json"], undefined, NEXT);
  const added = (await kata(["create", "Found by the next worker", "--parent", ticket, "--force-new", "--json"], undefined, NEXT)).issue.short_id;
  await kata(["close", added, "--done", "--message", MESSAGE, "--evidence", EVIDENCE[0], "--json"], undefined, NEXT);
  await kata(["unassign", ticket, "--json"], undefined, NEXT);
  // Nothing under the ticket is open now, so only dropping the close keeps the ticket open.
  await closeByDelegate(child, "mate-w2");

  const before = await record(ticket);
  const b = await resume(a);
  const results = [await b.view(), await b.view()];
  await b.core.session.settle(b.ctx);
  await idle(b);
  results.push(await b.view());
  expect((await show(ticket)).issue.status, "the pending close was carried out").toBe("open");
  expect(await record(ticket)).toEqual(before);
  const lines = claimAgainLines(results.map(result => result.text));
  expect(lines, results.map(result => result.text).join("\n---\n")).toHaveLength(1);
  expect(results.map(result => result.text).join("\n")).toMatch(/\bclos/i);
  const status = async () => planOf(await b.view()).phases.flatMap(phase => phase.tasks).find(task => task.ref === ticket)?.status;
  expect(["pending", "in_progress"]).toContain((await status())!);

  const again = await claim(ticket);
  await again(b);
  await b.view();
  await b.core.session.settle(b.ctx);
  await idle(b);
  expect((await show(ticket)).issue.status, "claiming again revived the dropped close").toBe("open");
  expect((await done(b, item)).failed).toBeFalsy();
  await idle(b);
  expect((await show(ticket)).issue.status).toBe("closed");
});

// The worker's one long command outlasts its claim: the sweep frees the ticket, the next worker has its turn, and the worker claims it again
// without having read its plan in between.
test("claimed again after another worker's turn and before the plan is read, a ticket stays open though its close was pending", async () => {
  const ticket = await ticketRef("Claimed after another's turn");
  const ITEM = "Implement parser module", item = `${ticket}: ${ITEM}`, TEXT = `Work "${ITEM}"`;
  const a = worker();
  await ok(a, "init", { items: [item] });
  // The first claim was made three hours ago: the plugin's clock and every deadline it reads are that much earlier until then.
  const AGO = 3 * HOUR;
  fault.skew = -AGO;
  fault.rewrite = (_args, out) => ({ ...out, stdout: out.stdout.replace(/(assignment_expires_on"?[:=]\s*"?)(\d{4}-[\d:.T-]+Z)/g, (_all: string, field: string, at: string) => field + new Date(Date.parse(at) - AGO).toISOString()) });
  const see = await claim(ticket);
  await see(a);
  const child = await pendingClose(a, ticket, item, TEXT);
  fault.skew = fault.rewrite = undefined;

  await sweptClaim(ticket);
  await kata(["claim", ticket, "--if-unowned", "--json"], undefined, NEXT);
  const added = (await kata(["create", "Found by the next worker", "--parent", ticket, "--force-new", "--json"], undefined, NEXT)).issue.short_id;
  await kata(["close", added, "--done", "--message", MESSAGE, "--evidence", EVIDENCE[0], "--json"], undefined, NEXT);
  await kata(["unassign", ticket, "--json"], undefined, NEXT);
  await closeByDelegate(child, "mate-w2");

  const again = await claim(ticket, "1h");
  await again(a);
  const results = [await a.view(), await a.view()];
  await a.core.session.settle(a.ctx);
  await idle(a);
  expect((await show(ticket)).issue.status, "the pending close was carried out").toBe("open");
  expect(results.map(result => result.text).join("\n")).toContain("pending close was dropped");
});

test("claimed again before anybody else took it, the work goes on", async () => {
  const ticket = await ticketRef("Claimed again");
  const item = `${ticket}: first pass`;
  const a = worker();
  await ok(a, "init", { items: [item, "Lead step"] });
  const see = await claim(ticket);
  await see(a);
  await sweptClaim(ticket);
  await expectRefused(a, ticket, "start", { task: item });
  const again = await claim(ticket);
  const renewed = await deadline(ticket);
  await again(a);
  await ok(a, "start", { task: item });
  await idle(a);
  expect(await deadline(ticket)).toBe(renewed!);
  expect((await done(a, item)).failed).toBeFalsy();
  await idle(a);
  expect((await show(ticket)).issue.status).toBe("closed");
});

for (const [when, past] of [["before", false], ["after", true]] as const) test(`Kata out of reach ${when} the deadline is an outage, not an expiry`, async () => {
  const ticket = await ticketRef(`Outage ${when}`);
  const item = `${ticket}: first pass`;
  const a = worker();
  await ok(a, "init", { items: [item, "Lead step"] });
  const see = await claim(ticket);
  await see(a);
  const until = (await deadline(ticket))!;
  expect(until, "the deadline was dropped").toBeDefined();
  if (past) setSystemTime(new Date(Date.parse(until) + 1000));
  fault.unreachable = () => true;
  const down = await op(a, "start", { task: item });
  await idle(a);
  expect(down.failed, down.text).toBeTruthy();
  expect(down.outage, down.text).toBe(true);
  expect(claimAgainLines([down.text]), down.text).toEqual([]);
  fault.unreachable = undefined;
  setSystemTime();
  await a.view();
  await ok(a, "start", { task: item });
  await idle(a);
  expect(await deadline(ticket)).toBe(until);
});

/** A timed claim made in Kata that no hook has shown to the plugin, with the deadline it got. */
async function claimed(title: string) {
  const ticket = await ticketRef(title);
  await claim(ticket);
  return { ticket, until: (await deadline(ticket))! };
}

for (const [how, takeOn] of [
  ["an MCP claim", async (a: Lead, ticket: string) => {
    const mcp = kataMcp({ binary, cwd, env });
    try {
      const answer = await mcp.call("claim", { ref: ticket, ttl_seconds: 7200 });
      expect(answer.isError, JSON.stringify(answer)).toBeFalsy();
      await a.core.tools.result(a.ctx, { mcp: "mcp__kata__kata_claim", input: { ref: ticket, ttl_seconds: 7200 }, isError: false, structuredContent: answer.structuredContent });
    } finally { mcp.stop(); }
  }],
  ["`next --claim`", async (a: Lead, ticket: string) => {
    // Kata 0.29 has the command; this is its answer for a claim it just made.
    const content = `OK next issue=${ticket.split("#")[1]} priority=1 owner=lead-actor title="Timed" changed=true held=true assignment_expires_on=${await deadline(ticket)}\n`;
    await a.core.tools.result(a.ctx, { shell: { command: "kata next --claim --ttl 2h --agent" }, content, isError: false, details: { exitCode: 0 } });
  }],
  ["`/todo ref`", async (a: Lead, ticket: string) => { await a.core.todo.command(a.ctx, `ref ${ticket}`); }],
] as const) test(`${how} leaves the claim its deadline`, async () => {
  const a = worker(); await a.view();
  const { ticket } = await claimed(`Deadline kept: ${how}`);
  const until = how === "an MCP claim" ? undefined : await deadline(ticket);
  await takeOn(a, ticket);
  await idle(a);
  await ok(a, "init", { items: ["First step"] });
  await idle(a);
  expect((await a.view()).view?.parent).toBe(ticket);
  const kept = await deadline(ticket);
  expect(kept).toBeDefined();
  if (until) expect(kept).toBe(until);
});

test("`KATA_REF` and a ticket item leave the claim its deadline", async () => {
  const configured = await claimed("Deadline kept: KATA_REF");
  process.env.KATA_REF = configured.ticket;
  const a = worker();
  await a.core.session.start(a.ctx);
  await ok(a, "init", { items: ["First step"] });
  await ok(a, "start", { task: "First step" });
  await idle(a);
  expect((await a.view()).view?.parent).toBe(configured.ticket);
  expect(await deadline(configured.ticket)).toBe(configured.until);

  delete process.env.KATA_REF;
  const item = await claimed("Deadline kept: ticket item");
  const b = worker();
  await ok(b, "init", { items: [`${item.ticket}: work it`] });
  await ok(b, "start", { task: `${item.ticket}: work it` });
  await idle(b);
  expect(await deadline(item.ticket)).toBe(item.until);
});

/** A lead whose plan sits under a ticket it claimed with a deadline. */
async function onParent(title: string) {
  const ticket = await ticketRef(title);
  const a = worker(); await a.view();
  await (await claim(ticket))(a);
  await ok(a, "init", { items: ["First step"] });
  await idle(a);
  return { a, ticket };
}
/** A lead with a ticket item whose claim it took with a deadline. */
async function onItem(title: string) {
  const ticket = await ticketRef(title), item = `${ticket}: work it`;
  const a = worker();
  await ok(a, "init", { items: ["Lead step", item] });
  await (await claim(ticket))(a);
  return { a, ticket, item };
}

test("a fork takes the timed claim over and does not claim the swept ticket back", async () => {
  const { a, ticket, item } = await onItem("Forked");
  await sweptClaim(ticket);
  const before = await record(ticket);
  const fork = lead({ entries: a.entries, id: a.id, fork: true });
  await fork.core.session.start(fork.ctx);
  await expectRefused(fork, ticket, "start", { task: item });
  expect(await record(ticket)).toEqual(before);
});

test("the automatic start of the next item does not claim a lapsed ticket back", async () => {
  const { a, ticket } = await onParent("Next item, lapsed");
  await ok(a, "append", { items: ["Second step"] });
  await sweptClaim(ticket);
  const before = await record(ticket);
  expect((await done(a, "First step")).failed).toBeFalsy();
  await idle(a);
  await a.view();
  await idle(a);
  const after = await record(ticket);
  expect(after.view.issue).toEqual(before.view.issue);
  expect(after.events).toEqual(before.events);
});

test("the user's `/todo ref` after a lapse counts as claiming again", async () => {
  const { a, ticket } = await onParent("Named again by the user");
  await sweptClaim(ticket);
  await expectRefused(a, ticket, "append", { items: ["Second step"] });
  await a.core.todo.command(a.ctx, `ref ${ticket}`);
  const result = await ok(a, "append", { items: ["Second step"] });
  expect(claimAgainLines([result.text]), result.text).toEqual([]);
});

test("`/todo ref` of a ticket another actor owns by now writes nothing to it", async () => {
  const { a, ticket } = await onParent("Named again after another took it");
  await kata(["claim", ticket, "--force", "--ttl", "2h", "--json"], undefined, NEXT);
  await expectRefused(a, ticket, "append", { items: ["Second step"] });
  await a.core.todo.command(a.ctx, `ref ${ticket}`);
  await expectRefused(a, ticket, "append", { items: ["Second step"] });
});

test("the user's takeover of a lapsed ticket item counts as claiming again, a model's does not", async () => {
  const { a, ticket, item } = await onItem("Taken over again");
  await sweptClaim(ticket);
  await expectRefused(a, ticket, "start", { task: item });
  await expectRefused(a, ticket, "start", { task: item, takeover: true });
  await a.core.todo.command(a.ctx, `takeover ${item}`);
  await ok(a, "start", { task: item });
  await idle(a);
  expect((await show(ticket)).issue.owner).toBe("lead-actor");
});

test("a spawn that names a lapsed ticket does not count as claiming again", async () => {
  const { a, ticket, item } = await onItem("Named by a spawn");
  await sweptClaim(ticket);
  const before = await record(ticket);
  const text = `Work "${item}"`;
  // Whether the spawn is refused or goes out untracked, it may not write to the ticket.
  await a.delegates.check([text], "late-call", undefined).catch(() => {});
  await a.delegates.apply(a.started("late", text, { call: "late-call" }));
  await a.delegates.apply({ type: "ranTool", id: "late" });
  await idle(a);
  expect(await record(ticket)).toEqual(before);
  await expectRefused(a, ticket, "start", { task: item });
});

test("a resume with `KATA_REF` naming a lapsed ticket does not count as claiming again", async () => {
  const { a, ticket } = await onParent("Named by KATA_REF at a resume");
  await sweptClaim(ticket);
  const before = await record(ticket);
  process.env.KATA_REF = ticket;
  const b = await resume(a);
  await b.view();
  await idle(b);
  expect(await record(ticket)).toEqual(before);
  await expectRefused(b, ticket, "append", { items: ["Second step"] });
});

for (const [why, lapsed] of [["with the claim still held", false], ["after the claim lapsed", true]] as const) test(`an attention start owed from an outage ${lapsed ? "writes nothing" : "is sent"} ${why}`, async () => {
  const ticket = await ticketRef(`Owed attention ${why}`);
  const a = worker();
  // The session's start is what makes it write attention.
  await a.core.session.start(a.ctx);
  await ok(a, "init", { items: ["Lead step"] });
  const see = await claim(ticket);
  const starts: string[][] = [];
  const isStart = (args: string[]) => args[0] === "agent-hook" && args[3] === "start" && args.includes(ticket);
  fault.unreachable = isStart;
  await see(a);
  fault.unreachable = undefined;
  if (lapsed) await sweptClaim(ticket);
  const before = await record(ticket);
  fault.refuse = args => { if (isStart(args)) starts.push(args); return undefined; };
  // Past the wait an owed start leaves between two tries.
  fault.skew = LIMITS.attentionRetryMs;
  await a.view();
  await idle(a);
  expect(starts).toHaveLength(lapsed ? 0 : 1);
  if (lapsed) expect(await record(ticket)).toEqual(before);
});

test("with the option unset the plugin makes the same Kata calls as with it off", async () => {
  async function calls(value: string | undefined) {
    const ticket = await ticketRef(`Calls, option ${value ?? "unset"}`);
    const a = worker(false);
    if (value !== undefined) process.env[KEEP] = value;
    const see = await claim(ticket);
    const made: string[] = [];
    fault.holding = async args => { made.push(args.slice(0, args[0] === "meta" || args[0] === "agent-hook" ? 2 : 1).join(" ")); };
    await a.view();
    await see(a);
    await ok(a, "init", { items: ["First step", "Second step"] });
    expect((await done(a, "First step")).failed).toBeFalsy();
    await a.view();
    await idle(a);
    fault.holding = undefined;
    return made.sort();
  }
  const unset = await calls(undefined);
  expect(await calls("0")).toEqual(unset);
});

test("with the option off an op naming a ticket no plan has asks Kata nothing about it", async () => {
  const ticket = await ticketRef("Named with no plan");
  const a = worker(false);
  await a.view();
  const made: string[] = [];
  fault.holding = async args => { made.push(args.slice(0, 2).join(" ")); };
  await done(a, ticket);
  fault.holding = undefined;
  expect(made.filter(call => call.startsWith("show "))).toEqual([]);
});
