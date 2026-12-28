import { afterEach, beforeEach, expect, test } from "bun:test";
import { META } from "../../core/model";
import { EVIDENCE, MESSAGE } from "../support/kata-fixture";
import { delegatesFixture } from "./delegates-fixture";

// `KATA_KEEP_CLAIM_EXPIRY` through the engine over real Kata: what the plan, the owed closes and the subagents do once a timed claim is past.
// Kata keeps the real clock and so its claims; `fault.skew` moves the plugin's past their deadlines.
const { lead, resume, show, kata, ticketRef, childRef, fault, latestSnapshot, reportsOf } = delegatesFixture();
// The setting has no option key: the core reads it from its environment.
beforeEach(() => { process.env.KATA_KEEP_CLAIM_EXPIRY = "1"; });
afterEach(() => { delete process.env.KATA_KEEP_CLAIM_EXPIRY; });
const PAST = 2 * 3_600_000, proof = { message: MESSAGE, evidence: EVIDENCE };

type Lead = ReturnType<typeof lead>;
const call = (a: Lead, op: string, params: Record<string, unknown> = {}) => a.core.todo.apply(a.ctx, op as never, params);
const ok = async (a: Lead, op: string, params: Record<string, unknown> = {}) => {
  const result = await call(a, op, params);
  expect(result.failed, result.text).toBeFalsy();
  return result;
};
const claim = async (ref: string, ttl = "1h") => {
  await kata(["claim", ref, "--ttl", ttl, "--json"]);
  await kata(["meta", "set", ref, "teammate", "lead-mate", "--json"]);
};
const issueOf = async (ref: string) => (await show(ref)).issue;
const written = async (ref: string) => { const view = await show(ref); return { issue: view.issue, comments: (view.comments ?? []).map((c: { body: string }) => c.body) }; };
const lapsedLines = (text: string) => text.split("\n").filter(line => /claim of .* expired or was taken\. Claim it again/.test(line));

async function onTicket() {
  const ticket = await ticketRef("Timed ticket");
  await claim(ticket);
  const a = lead();
  await ok(a, "init", { items: [`${ticket}: Timed step`, "Other step"] });
  await ok(a, "start", { task: "Timed step" });
  return { a, ticket };
}

test("a timed claim keeps its deadline and is saved, and once it is past every change to its ticket is refused and told once", async () => {
  const { a, ticket } = await onTicket();
  expect((await issueOf(ticket)).assignment_expires_on).toBeTruthy();
  expect(latestSnapshot(a.entries)!.timed!.map(([ref]) => ref)).toContain(ticket);
  const before = await written(ticket);
  fault.skew = PAST;
  const told = lapsedLines((await a.view()).text);
  expect(told.length).toBe(1);
  for (const [op, params] of [["start", { task: "Timed step" }], ["block", { task: "Timed step", reason: "waiting on a review" }], ["done", { task: "Timed step", ...proof }], ["drop", { task: "Timed step", message: "not needed after all" }], ["append", { items: [`${ticket}: another step`] }]] as const) {
    const refused = await call(a, op, params);
    expect(refused.failed, `${op}: ${refused.text}`).toBeTruthy();
    expect(refused.text).toContain(`kata claim ${ticket}`);
    expect(lapsedLines(refused.text).length).toBe(0);
  }
  expect(await written(ticket)).toEqual(before);
  // The worker claims it again: the refusals end.
  fault.skew = undefined;
  await claim(ticket, "5h");
  fault.skew = PAST;
  await ok(a, "start", { task: "Timed step" });
});

test("a ticket close still owed at the deadline is dropped with no comment, the item opens again, and a new claim does not revive it", async () => {
  const { a, ticket } = await onTicket();
  await ok(a, "done", { task: "Other step", ...proof });
  fault.throttled = args => args[0] === "close" && args[1] === ticket;
  const delayed = await call(a, "done", { task: "Timed step", ...proof });
  expect(latestSnapshot(a.entries)!.pendingCloses?.length, delayed.text).toBe(1);
  const before = await written(ticket);
  fault.throttled = undefined;
  fault.skew = PAST;
  const view = await a.view();
  expect(view.text).toContain("Its pending close was dropped");
  expect(view.text).toContain(`[ ] ${ticket}: Timed step`);
  expect(latestSnapshot(a.entries)!.pendingCloses).toBeUndefined();
  expect(await written(ticket)).toEqual(before);
  fault.skew = undefined;
  await claim(ticket, "5h");
  await a.view();
  await a.view();
  expect((await issueOf(ticket)).status).toBe("open");
});

test("a plain task's delayed close is dropped once its claim is past", async () => {
  const a = lead();
  const parent = await a.plan(["Delayed task", "Later task"]);
  const ref = await childRef(parent, "Delayed task");
  await claim(ref);
  await ok(a, "start", { task: "Delayed task" });
  fault.throttled = args => args[0] === "close" && args[1] === ref;
  await call(a, "done", { task: "Delayed task", ...proof });
  expect(latestSnapshot(a.entries)!.retries.length).toBe(1);
  fault.throttled = undefined;
  fault.skew = PAST;
  await a.view();
  expect(latestSnapshot(a.entries)!.retries.length).toBe(0);
  expect((await issueOf(ref)).status).toBe("open");
});

test("under a lapsed parent its own steps go on, a new one is refused, and the parent is left open", async () => {
  const a = lead();
  const parent = await a.plan(["Own step"]);
  await claim(parent);
  await a.view();
  const before = await written(parent);
  fault.skew = PAST;
  const refused = await call(a, "append", { items: ["A step under it"] });
  expect(refused.failed, refused.text).toBeTruthy();
  expect(refused.text).toContain(`kata claim ${parent}`);
  await ok(a, "done", { task: "Own step", ...proof });
  await a.view();
  expect((await issueOf(await childRef(parent, "Own step"))).status).toBe("closed");
  expect(await written(parent)).toEqual(before);
});

test("a resumed session reads the timed claim from its saved state and does not claim the swept ticket back", async () => {
  const { a, ticket } = await onTicket();
  await kata(["unassign", ticket, "--json"]);
  const before = await written(ticket);
  const b = await resume(a);
  const refused = await call(b, "start", { task: "Timed step" });
  expect(refused.failed, refused.text).toBeTruthy();
  expect(refused.text).toContain(`kata claim ${ticket}`);
  expect(await written(ticket)).toEqual(before);
});

// The sweep's state, seen by the session: the ticket is unowned and the lapse told.
async function swept() {
  const { a, ticket } = await onTicket();
  await kata(["unassign", ticket, "--json"]);
  await a.view();
  return { a, ticket };
}
const commands = [["/todo ref", (ticket: string) => `ref ${ticket}`], ["/todo takeover of the item already in progress", () => "takeover Timed step"]] as const;

for (const [name, command] of commands) test(`${name} claims a lapsed ticket again, and leaves another actor's alone`, async () => {
  const { a, ticket } = await swept();
  fault.failing = args => args[0] === "claim";
  await a.core.todo.command(a.ctx, command(ticket));
  fault.failing = undefined;
  expect((await issueOf(ticket)).owner).toBeUndefined();
  expect((await call(a, "start", { task: "Timed step" })).text).toContain(`kata claim ${ticket} --ttl 1h`);
  await a.core.todo.command(a.ctx, command(ticket));
  expect((await issueOf(ticket)).owner).toBe("lead-actor");
  await ok(a, "start", { task: "Timed step" });

  await kata(["claim", ticket, "--force", "--as", "actor-b", "--json"]);
  await a.view();
  const before = await written(ticket);
  await a.core.todo.command(a.ctx, command(ticket));
  expect(await written(ticket)).toEqual(before);
});

test("a model's takeover neither lifts a lapse nor claims", async () => {
  const { a, ticket } = await swept();
  const before = await written(ticket);
  const refused = await call(a, "start", { task: "Timed step", takeover: true });
  expect(refused.failed, refused.text).toBeTruthy();
  expect(refused.text).toContain(`kata claim ${ticket} --ttl 1h`);
  expect(await written(ticket)).toEqual(before);
});

async function delegated(a: Lead) {
  const parent = await a.plan(["Handed out", "Lead step"]);
  const ref = await childRef(parent, "Handed out");
  await claim(ref);
  await a.delegates.apply(a.started("worker", 'Work "Handed out"'));
  expect(a.delegates.agent("worker")!.ref).toBe(ref);
  return ref;
}

test("a subagent that ends after the deadline leaves its report as a comment and nothing else", async () => {
  const a = lead();
  const ref = await delegated(a);
  await a.delegates.apply({ type: "ranTool", id: "worker" });
  const before = await written(ref);
  fault.skew = PAST;
  await a.delegates.apply({ type: "reported", id: "worker", text: "Half of it is done." });
  await a.delegates.apply({ type: "exited", id: "worker", outcome: "completed" });
  await a.view();
  await a.core.tools.idle(5000);
  expect((await reportsOf(ref)).length).toBe(1);
  const after = await written(ref);
  expect(after.issue.metadata).toEqual(before.issue.metadata);
  expect(after.issue.owner).toBe(before.issue.owner);
  expect(after.comments.length).toBe(before.comments.length + 1);
});

test("a subagent rolled back after the deadline writes nothing", async () => {
  const a = lead();
  const ref = await delegated(a);
  const before = await written(ref);
  fault.skew = PAST;
  await a.delegates.apply({ type: "exited", id: "worker", outcome: "aborted" });
  await a.view();
  await a.core.tools.idle(5000);
  expect(await written(ref)).toEqual(before);
});

test("with the option off the same claim loses its deadline and nothing new is saved or written", async () => {
  const ticket = await ticketRef("Untimed ticket");
  await claim(ticket);
  delete process.env.KATA_KEEP_CLAIM_EXPIRY;
  const a = lead();
  await ok(a, "init", { items: [`${ticket}: Plain step`] });
  await ok(a, "start", { task: "Plain step" });
  const issue = await issueOf(ticket);
  expect(issue.assignment_expires_on).toBeUndefined();
  expect(issue.metadata[META.timedBy]).toBeUndefined();
  expect(latestSnapshot(a.entries)).not.toHaveProperty("timed");
});
