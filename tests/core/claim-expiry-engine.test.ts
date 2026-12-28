import type { DelegateRecord } from "../../core/delegate-record";
import { afterEach, beforeEach, expect, test } from "bun:test";
import { CLAIM_EXPIRED, META } from "../../core/model";
import { EVIDENCE, MESSAGE } from "../support/kata-fixture";
import { memoryDelegateStore } from "../support/kata-fixture";
import { recordStore } from "../../core/delegates";
import { delegatesFixture } from "./delegates-fixture";

// `KATA_KEEP_CLAIM_EXPIRY` through the engine over real Kata: what the plan, the owed closes and the subagents do once a timed claim is past.
// Kata keeps the real clock and so its claims; `fault.skew` moves the plugin's past their deadlines.
const { lead, resume, show, kata, run, cwd, ticketRef, childRef, deleteIssue, sweptClaim, fault, latestSnapshot, reportsOf } = delegatesFixture();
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
  expect(latestSnapshot(a.entries)!.claims!.marks!.map(([ref]) => ref)).toContain(ticket);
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
  expect(latestSnapshot(a.entries)).not.toHaveProperty("claims");
});

const view = async (a: Lead) => (await a.view()).text as string;
/** The lead's own shell command, run in Kata and shown to the plugin as the host's result. */
async function shell(a: Lead, command: string, args: string[]) {
  const out = await run(args, cwd);
  expect(out.code, out.stderr).toBe(0);
  await a.core.tools.result(a.ctx, { shell: { command, cwd }, content: out.stdout, isError: false, details: { exitCode: 0 } });
  await a.core.tools.idle(5000);
}
const shellClaim = (a: Lead, ref: string, ttl = "5h") => shell(a, `kata claim ${ref} --ttl ${ttl} --agent`, ["claim", ref, "--ttl", ttl, "--agent"]);
/** The plugin's clock is past every one-hour deadline from the moment `when` answers true. */
function lateOnce(when: () => boolean) {
  Object.defineProperty(fault, "skew", { configurable: true, enumerable: true, get: () => when() ? PAST : 0, set: value => { Object.defineProperty(fault, "skew", { configurable: true, enumerable: true, writable: true, value }); } });
}

test("other work starts beside a lapsed item in progress, which goes back in the plan with no write", async () => {
  const { a, ticket } = await onTicket();
  fault.skew = PAST;
  const before = await written(ticket);
  const started = await ok(a, "start", { task: "Other step" });
  expect(started.text).toContain(`[ ] ${ticket}: Timed step`);
  expect(await written(ticket)).toEqual(before);
});

async function onParent() {
  const parent = await ticketRef("Explicit parent");
  await claim(parent);
  const a = lead();
  await a.core.todo.command(a.ctx, `ref ${parent}`);
  await ok(a, "init", { items: ["Old step"] });
  return { a, parent, old: await childRef(parent, "Old step") };
}

test("a replace or append that would create under a lapsed parent changes nothing", async () => {
  const { a, parent, old } = await onParent();
  const ticket = await ticketRef("Beside it");
  fault.skew = PAST;
  const before = [await written(old), await written(ticket)];
  for (const [op, params] of [["init", { items: ["New step"], replace: true }], ["append", { items: [`${ticket}: a ticket item`, "A plain one"] }]] as const) {
    const refused = await call(a, op, params);
    expect(refused.failed, refused.text).toBeTruthy();
    expect(refused.text).toContain(`kata claim ${parent}`);
  }
  expect([await written(old), await written(ticket)]).toEqual(before);
  expect(await view(a)).not.toContain("a ticket item");
});

test("a replace that leaves a lapsed ticket item out takes it from the plan with no write", async () => {
  const { a, ticket } = await onTicket();
  fault.skew = PAST;
  const before = await written(ticket);
  const replaced = await ok(a, "init", { items: ["Other step"], replace: true });
  expect(replaced.text).not.toContain("Timed step (");
  expect(replaced.text).not.toContain(`${ticket}: Timed step`);
  expect(await written(ticket)).toEqual(before);
});

test("a step nobody owns under a lapsed parent is not finished or dropped", async () => {
  const { a, parent, old } = await onParent();
  await kata(["unassign", old, "--json"]);
  await a.view();
  fault.skew = PAST;
  const before = await written(old);
  for (const [op, params] of [["done", proof], ["drop", { message: "not needed after all" }]] as const) {
    const refused = await call(a, op, { task: "Old step", ...params });
    expect(refused.failed, refused.text).toBeTruthy();
    expect(refused.text).toContain(`kata claim ${parent}`);
  }
  expect(await written(old)).toEqual(before);
});

test("a new step that a lapsed step would block is made without that link", async () => {
  const a = lead();
  const parent = await a.plan(["First phase step"]);
  const first = await childRef(parent, "First phase step");
  await shellClaim(a, first, "1h");
  fault.skew = PAST;
  const before = (await issueOf(first)).revision;
  await ok(a, "append", { phase: "Later", items: ["Second phase step"] });
  await childRef(parent, "Second phase step");
  expect((await issueOf(first)).revision).toBe(before);
});

test("a new step that resembles a lapsed ticket is made without the link to it", async () => {
  const title = "Refactor the parser cache layer for the importer";
  const ticket = await ticketRef(title);
  const a = lead();
  const parent = await a.plan(["Something else"]);
  await shellClaim(a, ticket, "1h");
  await kata(["unassign", ticket, "--json"]);
  await a.view();
  const before = await written(ticket);
  await ok(a, "append", { items: [title] });
  await childRef(parent, title);
  expect((await written(ticket)).issue.revision).toBe(before.issue.revision);
});

test("after the sweep, `/todo ref` takes the ticket back, clears the flag and says it claimed it", async () => {
  const { a, parent } = await onParent();
  await sweptClaim(parent);
  await a.view();
  const reply = (await a.core.todo.command(a.ctx, `ref ${parent}`)).text;
  expect(reply).toContain(`Claimed ${parent} again.`);
  const now = await issueOf(parent);
  expect(now.owner).toBe("lead-actor");
  expect(now.metadata["work.attention"]).toBe("ok");
  expect(now.metadata["work.attention_msg"]).toBeUndefined();
  expect(await view(a)).not.toContain("Claim it again");

  const other = await onParent();
  await kata(["claim", other.parent, "--force", "--as", "actor-b", "--json"]);
  expect((await other.a.core.todo.command(other.a.ctx, `ref ${other.parent}`)).text).toContain("actor-b");
});

test("a claim that failed with nothing to show it leaves no mark", async () => {
  const ticket = await ticketRef("Never held");
  await kata(["claim", ticket, "--as", "actor-b", "--json"]);
  const a = lead();
  await a.view();
  await a.core.tools.result(a.ctx, { shell: { command: `kata claim ${ticket} --ttl 1h | tail -0`, cwd }, content: "", isError: false, details: { exitCode: 0 } });
  await kata(["unassign", ticket, "--json"]);
  expect((await view(a))).not.toContain("Claim it again");
  await ok(a, "init", { items: [`${ticket}: Take it`] });
  await ok(a, "start", { task: "Take it" });
  expect((await issueOf(ticket)).owner).toBe("lead-actor");
});

test("the worker's own release is no lapse", async () => {
  const { a, ticket } = await onTicket();
  await shell(a, `kata unassign ${ticket}`, ["unassign", ticket]);
  expect(await view(a)).not.toContain("Claim it again");
});

test("a ticket closed and reopened, or closed by the next worker, asks for no claim", async () => {
  const reopened = await onTicket();
  await kata(["close", reopened.ticket, "--wontfix", "--message", "Closed by the person while the session held it, so that the test can reopen it later.", "--json"]);
  await reopened.a.view();
  await kata(["reopen", reopened.ticket, "--json"]);
  await kata(["claim", reopened.ticket, "--force", "--as", "actor-b", "--json"]);
  expect(await view(reopened.a)).not.toContain("Claim it again");

  const taken = await onTicket();
  await kata(["claim", taken.ticket, "--force", "--as", "actor-b", "--json"]);
  await kata(["close", taken.ticket, "--wontfix", "--message", "Closed by the next worker, which took the ticket over from the session under test.", "--as", "actor-b", "--json"]);
  expect(await view(taken.a)).not.toContain("Claim it again");
});

test("claimed again while its subagent works it, a ticket keeps the subagent's marks", async () => {
  const a = lead();
  const ref = await delegated(a);
  await a.delegates.apply({ type: "ranTool", id: "worker" });
  fault.skew = PAST;
  await a.view();
  await shellClaim(a, ref);
  await a.view();
  expect((await issueOf(ref)).metadata).toMatchObject({ "omp.subagent_id": "worker", teammate: "mate-worker" });
});

async function closeOwed() {
  const { a, ticket } = await onTicket();
  await ok(a, "done", { task: "Other step", ...proof });
  fault.throttled = args => args[0] === "close" && args[1] === ticket;
  await call(a, "done", { task: "Timed step", ...proof });
  expect(latestSnapshot(a.entries)!.pendingCloses?.length).toBe(1);
  return { a, ticket };
}

test("a renewal the lead's shell made is no lapse, however late the next read comes", async () => {
  const { a, ticket } = await closeOwed();
  // Piped, so the plugin sees the claim and reads nothing for it.
  expect((await run(["claim", ticket, "--ttl", "5h"], cwd)).code).toBe(0);
  await a.core.tools.result(a.ctx, { shell: { command: `kata claim ${ticket} --ttl 5h | tail -1`, cwd }, content: "", isError: false, details: { exitCode: 0 } });
  await a.core.tools.idle(5000);
  fault.skew = PAST;
  expect(await view(a)).not.toContain("expired");
  expect(latestSnapshot(a.entries)!.pendingCloses?.length).toBe(1);
});

test("a renewal a subagent's shell made is no lapse either", async () => {
  const { a, ticket } = await closeOwed();
  await a.delegates.apply(a.started("renewer", "Look around the repository"));
  expect((await run(["claim", ticket, "--ttl", "5h"], cwd)).code).toBe(0);
  await a.delegate("renewer").shell(`kata claim ${ticket} --ttl 5h`);
  fault.skew = PAST;
  await a.view();
  expect(latestSnapshot(a.entries)!.pendingCloses?.length).toBe(1);
});

test("a rollback puts no deadline on the claim the user made since", async () => {
  const a = lead();
  const ref = await delegated(a);
  fault.skew = PAST;
  await a.view();
  // The user's own claim since, with no deadline.
  await kata(["unassign", ref, "--json"]);
  await kata(["claim", ref, "--json"]);
  await a.delegates.apply({ type: "exited", id: "worker", outcome: "aborted" });
  await a.view();
  await a.core.tools.idle(5000);
  expect((await issueOf(ref)).assignment_expires_on).toBeUndefined();
});

test("a takeover the start refuses claims nothing", async () => {
  const { a, ticket } = await onTicket();
  await a.delegates.apply(a.started("holder", 'Work "Timed step"'));
  await kata(["unassign", ticket, "--json"]);
  await a.view();
  await a.core.todo.command(a.ctx, "takeover Timed step");
  expect((await issueOf(ticket)).owner).toBeUndefined();
});

test("a teammate whose turn ends after the deadline keeps its record", async () => {
  const a = lead();
  const parent = await a.plan(["Handed out", "Lead step"]);
  const ref = await childRef(parent, "Handed out");
  await claim(ref);
  await a.delegates.apply(a.started("mate", 'Work "Handed out"', { isTeammate: true }));
  await a.delegates.apply({ type: "ranTool", id: "mate" });
  fault.skew = PAST;
  await a.delegates.apply({ type: "reported", id: "mate", text: "First turn." });
  await a.delegates.apply({ type: "exited", id: "mate", outcome: "completed" });
  await a.view();
  await a.core.tools.idle(5000);
  expect((await reportsOf(ref)).length).toBe(1);
  expect(a.delegates.agent("mate")!.finished).toBeFalsy();
});

test("a subagent of a session the lead left posts its report and writes nothing else", async () => {
  let current = "";
  const records = memoryDelegateStore();
  const all = () => new Map(records.records().map(r => [r.id, r]));
  const store = recordStore(() => new Map([...all()].filter(([, r]) => r.leadSessionId === current)), ctx => records.of(ctx), record => records.put(record as DelegateRecord), () => [...all().values()].filter(r => r.leadSessionId !== current));
  store.get = id => records.get(id);
  const a = lead(undefined, undefined, undefined, Object.assign(records, { left: store.left }));
  current = a.id;
  const ref = await delegated(a);
  await a.delegates.apply({ type: "ranTool", id: "worker" });
  const next = `${a.id}-next`;
  await a.core.session.start({ ...a.ctx, sessionManager: { getSessionId: () => next, getBranch: () => [], getHeader: () => ({}) } });
  current = next;
  await kata(["unassign", ref, "--json"]);
  await kata(["meta", "set", ref, "work.attention", "needs-human", "--json"]);
  await kata(["meta", "set", ref, "work.attention_msg", "claim expired without hand-off", "--json"]);
  const before = await written(ref);
  await a.delegates.apply({ type: "reported", id: "worker", text: "Finished after the switch." });
  await a.delegates.apply({ type: "exited", id: "worker", outcome: "completed" });
  await a.core.tools.idle(5000);
  expect((await reportsOf(ref)).length).toBe(1);
  const after = await written(ref);
  expect(after.issue.owner).toBeUndefined();
  expect(after.issue.metadata).toEqual(before.issue.metadata);
});

test("a lapsed parent moved to another project stays lapsed, and the line follows its new ref", async () => {
  const { a, parent } = await onParent();
  await kata(["unassign", parent, "--json"]);
  await kata(["projects", "create", "claim-moved", "--json"]);
  const moved = await kata(["move", parent, "claim-moved", "--json"]);
  const now = `claim-moved#${moved.issue.short_id}`;
  const told = await view(a);
  expect(told).toContain(`kata claim ${now}`);
  const refused = await call(a, "append", { items: ["After the move"] });
  expect(refused.failed, refused.text).toBeTruthy();
});

test("a close a lapse dropped does not come back with an earlier point of the session", async () => {
  const { a, ticket } = await closeOwed();
  const earlier = a.entries.length;
  fault.throttled = undefined;
  fault.skew = PAST;
  await a.view();
  a.entries.length = earlier;
  await a.core.session.tree(a.ctx);
  const text = await view(a);
  expect(latestSnapshot(a.entries)!.pendingCloses).toBeUndefined();
  expect(text).toContain(`[ ] ${ticket}: Timed step`);
});

test("a deadline that passes under a block leaves the item unblocked", async () => {
  const { a, ticket } = await onTicket();
  lateOnce(() => !!latestSnapshot(a.entries)?.named?.some(t => t.status === "blocked"));
  const refused = await call(a, "block", { task: "Timed step", reason: "waiting for the review to finish" });
  expect(refused.failed, refused.text).toBeTruthy();
  fault.skew = 0;
  expect(await view(a)).not.toContain("waiting for the review");
  expect((await issueOf(ticket)).metadata["todo.status"]).not.toBe("blocked");
});

test("a deadline that passes while a parked close is put off leaves the item open", async () => {
  const { a, ticket } = await onTicket();
  await ok(a, "done", { task: "Other step", ...proof });
  await ok(a, "block", { task: "Timed step", reason: "waiting for the review to finish" });
  let late = false;
  fault.throttled = args => { if (args[0] !== "close" || args[1] !== ticket) return false; return late = true; };
  lateOnce(() => late);
  await call(a, "done", { task: "Timed step", ...proof });
  fault.skew = 0;
  expect(await view(a)).not.toContain(`[x] ${ticket}: Timed step`);
});

test("a restored ticket's item is told as restored, by its title and its full id", async () => {
  const { a, ticket } = await onTicket();
  const uid = (await issueOf(ticket)).uid;
  await deleteIssue(ticket);
  await a.view();
  expect((await call(a, "done", { task: uid, ...proof })).text).toContain("was deleted");
  await kata(["restore", ticket, "--json"]);
  for (const task of ["Timed step", uid]) expect((await call(a, "done", { task, ...proof })).text).toContain("exists again");
});

test("a session that ends with the deadline past and the owner unchanged writes nothing", async () => {
  const { a, ticket } = await onTicket();
  fault.skew = PAST;
  const before = await written(ticket);
  await a.core.session.stop(a.ctx, []);
  await a.core.session.shutdown(a.ctx);
  await a.core.tools.idle(5000);
  expect(await written(ticket)).toEqual(before);
});

test("rm, unblock, reopening a finished step and pausing one are refused on a lapsed ticket", async () => {
  const ticket = await ticketRef("Every change");
  await claim(ticket);
  const a = lead();
  await ok(a, "init", { items: [`${ticket}: Finished part`, `${ticket}: Held part`, `${ticket}: Blocked part`] });
  await ok(a, "done", { task: "Finished part", ...proof });
  await ok(a, "block", { task: "Blocked part", reason: "waiting for the review to finish" });
  await ok(a, "start", { task: "Held part" });
  fault.skew = PAST;
  await a.view();
  const before = await written(ticket);
  for (const [op, task] of [["rm", "Held part"], ["unblock", "Blocked part"], ["start", "Finished part"], ["start", "Held part"]] as const) {
    const refused = await call(a, op, { task });
    expect(refused.failed, `${op} ${task}: ${refused.text}`).toBeTruthy();
  }
  expect(await written(ticket)).toEqual(before);
});

test("a claim by short id or through a shell variable is followed like any other", async () => {
  for (const [spell, word] of [[(ref: string) => ref.split("#")[1]!, "short"], [() => '"$ref"', "variable"]] as const) {
    const ticket = await ticketRef(`Spelled as a ${word} ref`);
    const a = lead();
    await a.view();
    const out = await run(["claim", ticket, "--ttl", "1h", "--json"], cwd);
    await a.core.tools.result(a.ctx, { shell: { command: `kata claim ${spell(ticket)} --ttl 1h --json`, cwd }, content: JSON.stringify(JSON.parse(out.stdout)), isError: false, details: { exitCode: 0 } });
    await a.core.tools.idle(5000);
    await a.view();
    expect(latestSnapshot(a.entries)?.claims?.marks?.map(([ref]) => ref), word).toContain(ticket);
  }
});

test("another worker's session takes over the ticket a dead one held, and the first sees its new step on claiming again", async () => {
  const { a, ticket, old } = await onParent().then(o => ({ a: o.a, ticket: o.parent, old: o.old }));
  await kata(["unassign", old, "--json"]);
  await kata(["unassign", ticket, "--json"]);
  process.env.KATA_AUTHOR = "actor-b";
  fault.refuse = async (args, opts) => run(args, opts.cwd, undefined, { KATA_AUTHOR: "actor-b" }, opts.input);
  try {
    const b = lead();
    expect((await run(["claim", ticket, "--ttl", "1h"], cwd, undefined, { KATA_AUTHOR: "actor-b" })).code).toBe(0);
    await b.core.todo.command(b.ctx, `ref ${ticket}`);
    await ok(b, "append", { items: ["Step of the next worker"] });
    expect((await show(ticket)).issue.owner).toBe("actor-b");
    await kata(["unassign", ticket, "--json"]);
  } finally {
    delete process.env.KATA_AUTHOR;
    fault.refuse = undefined;
  }
  await a.view();
  await claim(ticket);
  expect(await view(a)).toContain("Step of the next worker");
});

test("under a lapsed parent the close its own step still owes is made", async () => {
  const { a, old } = await onParent();
  fault.throttled = args => args[0] === "close" && args[1] === old;
  await call(a, "done", { task: "Old step", ...proof });
  fault.throttled = undefined;
  fault.skew = PAST;
  await a.view();
  await a.core.tools.idle(5000);
  await a.view();
  expect((await issueOf(old)).status).toBe("closed");
});

test("a worker restarted under its own name gets back the ticket its subagent held when it crashed", async () => {
  const crashed = lead();
  const ref = await delegated(crashed);
  await crashed.view();
  await sweptClaim(ref);
  const a = lead();
  await a.view();
  await claim(ref);
  await ok(a, "init", { items: [`${ref}: Pick it up`] });
  await ok(a, "start", { task: "Pick it up" });
  const { metadata } = await issueOf(ref);
  expect(metadata["omp.subagent_id"]).toBeUndefined();
  expect(metadata.teammate).toBe("lead-mate");
});

test("a subagent that ends after the next worker closed its ticket posts its report and nothing else, though the plan was read in between", async () => {
  const { a, ticket } = await onTicket();
  await a.delegates.apply(a.started("worker", 'Work "Timed step"'));
  expect(a.delegates.agent("worker")!.ref).toBe(ticket);
  await a.delegates.apply({ type: "ranTool", id: "worker" });
  await kata(["claim", ticket, "--force", "--as", "actor-b", "--json"]);
  await kata(["close", ticket, "--wontfix", "--message", "Closed by the next worker, which took the ticket over from the session under test.", "--as", "actor-b", "--json"]);
  await a.view();
  const before = await written(ticket);
  await a.delegates.apply({ type: "reported", id: "worker", text: "Done on my side." });
  await a.delegates.apply({ type: "exited", id: "worker", outcome: "completed" });
  await a.view();
  await a.core.tools.idle(5000);
  expect((await issueOf(ticket)).metadata).toEqual(before.issue.metadata);
  expect((await reportsOf(ticket)).length).toBe(1);
});

test("a claim and a release in one command is no lapse", async () => {
  const { a, ticket } = await onTicket();
  await kata(["claim", ticket, "--ttl", "5m", "--json"]);
  const out = await run(["unassign", ticket, "--agent"], cwd);
  await a.core.tools.result(a.ctx, { shell: { command: `kata claim ${ticket} --ttl 5m && kata unassign ${ticket}`, cwd }, content: `OK claim ${ticket}\n${out.stdout}`, isError: false, details: { exitCode: 0 } });
  await a.core.tools.idle(5000);
  expect(await view(a)).not.toContain("Claim it again");
});

test("a PR wait a lapse dropped does not come back with an earlier point of the session", async () => {
  const { a, ticket } = await onTicket();
  await ok(a, "block", { task: "Timed step", evidence: ["pr:https://github.com/o/r/pull/1"] });
  const earlier = a.entries.length;
  fault.skew = PAST;
  await a.view();
  fault.skew = undefined;
  await claim(ticket, "5h");
  await a.view();
  expect((await issueOf(ticket)).metadata["todo.wait"]).toBeUndefined();
  a.entries.length = earlier;
  await a.core.session.tree(a.ctx);
  const text = await view(a);
  expect(text).toContain(`[ ] ${ticket}: Timed step`);
  expect((await issueOf(ticket)).metadata["todo.wait"]).toBeUndefined();
});

test("a deleted ticket that had a timed claim does not block a step that cites it", async () => {
  const { a, ticket } = await onTicket();
  await deleteIssue(ticket);
  await ok(a, "append", { items: [`Follow up on ${ticket}`] });
});

test("a lapsed step set back beside other work stays pending on the next read", async () => {
  const a = lead();
  const parent = await a.plan(["Lapsing step", "Other step"]);
  const ref = await childRef(parent, "Lapsing step");
  await claim(ref);
  await ok(a, "start", { task: "Lapsing step" });
  fault.skew = PAST;
  await ok(a, "start", { task: "Other step" });
  const text = await view(a);
  expect(text).toContain("[ ] Lapsing step");
});

test("the line about a dropped close does not say the issue is closed once the worker released it", async () => {
  const { a, ticket } = await closeOwed();
  fault.throttled = undefined;
  fault.skew = PAST;
  // The drain finds the lapse with nobody there to read its line.
  await a.core.session.settle(a.ctx);
  await a.core.tools.idle(5000);
  await shell(a, `kata unassign ${ticket}`, ["unassign", ticket]);
  const text = await view(a);
  expect(text).toContain("pending close was dropped");
  expect(text).not.toContain("closed now");
});

test("with the option turned off, a resumed session saves nothing of the timed claims", async () => {
  const { a } = await onTicket();
  expect(latestSnapshot(a.entries)!.claims).toBeTruthy();
  delete process.env.KATA_KEEP_CLAIM_EXPIRY;
  const b = await resume(a);
  await b.view();
  expect(latestSnapshot(b.entries)).not.toHaveProperty("claims");
});

test("a close held again after a lapse dropped it survives a return to that point of the session", async () => {
  const a = lead();
  const item = "Shared work", text = `Work "${item}"`;
  await a.plan([item, "Lead step"]);
  for (const id of ["w1", "w2"]) {
    await a.delegates.check([text], `${id}-call`, { run: "wf_held" });
    await a.delegates.apply(a.started(id, text, { call: `${id}-call`, run: "wf_held" }));
  }
  const ref = a.delegates.agent("w1")!.ref!;
  for (const id of ["w2", "w1"]) {
    await a.delegates.apply({ type: "ranTool", id });
    await a.delegates.apply({ type: "reported", id, text: `${id} finished.` });
    await a.delegates.apply({ type: "exited", id, outcome: "completed" });
  }
  await a.view();
  await claim(ref);
  await ok(a, "done", { task: item, ...proof });
  expect(latestSnapshot(a.entries)!.held?.length).toBe(1);
  fault.skew = PAST;
  await a.view();
  expect(latestSnapshot(a.entries)!.held).toBeUndefined();
  fault.skew = undefined;
  await claim(ref, "5h");
  await ok(a, "done", { task: item, ...proof });
  expect(latestSnapshot(a.entries)!.held?.length).toBe(1);
  await a.core.session.tree(a.ctx);
  await a.view();
  expect(latestSnapshot(a.entries)!.held?.length).toBe(1);
});

test("a subagent's earlier claim does not judge the lead's later renewal", async () => {
  const ticket = await ticketRef("Untimed at first");
  await kata(["claim", ticket, "--json"]);
  await kata(["meta", "set", ticket, "teammate", "lead-mate", "--json"]);
  const a = lead();
  await ok(a, "init", { items: [`${ticket}: Timed step`, "Other step"] });
  await ok(a, "start", { task: "Timed step" });
  await a.delegates.apply(a.started("renewer", "Look around the repository"));
  expect((await run(["claim", ticket, "--ttl", "30m"], cwd)).code).toBe(0);
  await a.delegate("renewer").shell(`kata claim ${ticket} --ttl 30m`);
  await a.view();
  await ok(a, "done", { task: "Other step", ...proof });
  fault.throttled = args => args[0] === "close" && args[1] === ticket;
  await call(a, "done", { task: "Timed step", ...proof });
  await shellClaim(a, ticket, "2h");
  const text = await view(a);
  expect(text).not.toContain("expired");
  expect(latestSnapshot(a.entries)!.pendingCloses?.length).toBe(1);
});

test("a close a lapse dropped stays dropped when a restarted process returns to an earlier point of the session", async () => {
  const { a, ticket } = await closeOwed();
  const earlier = a.entries.length;
  fault.throttled = undefined;
  fault.skew = PAST;
  await a.view();
  const b = await resume(a);
  b.entries.length = earlier;
  await b.core.session.tree(b.ctx);
  expect(await view(b)).toContain(`[ ] ${ticket}: Timed step`);
});

test("a renewal made in time stands although the sweep's flag is still on the ticket", async () => {
  const { a, ticket } = await closeOwed();
  // As a claim the plugin never saw leaves it: the flag of an earlier sweep, on a ticket held again.
  await kata(["meta", "set", ticket, META.attention, "needs-human", "--json"]);
  await kata(["meta", "set", ticket, META.attentionMsg, CLAIM_EXPIRED, "--json"]);
  expect((await run(["claim", ticket, "--ttl", "5h"], cwd)).code).toBe(0);
  await a.core.tools.result(a.ctx, { shell: { command: `kata claim ${ticket} --ttl 5h | tail -1`, cwd }, content: "", isError: false, details: { exitCode: 0 } });
  await a.core.tools.idle(5000);
  fault.skew = PAST;
  expect(await view(a)).not.toContain("expired");
  expect(latestSnapshot(a.entries)!.pendingCloses?.length).toBe(1);
});

test("a lapsed step stays pending after it is claimed again, until it is started", async () => {
  const a = lead();
  const parent = await a.plan(["Lapsing step", "Other step"]);
  const ref = await childRef(parent, "Lapsing step");
  await claim(ref);
  await ok(a, "start", { task: "Lapsing step" });
  fault.skew = PAST;
  await ok(a, "start", { task: "Other step" });
  fault.skew = undefined;
  await shellClaim(a, ref);
  await a.view();
  expect(await view(a)).toContain("[ ] Lapsing step");
  await ok(a, "start", { task: "Lapsing step" });
  expect(await view(a)).toContain("[/] Lapsing step");
});

async function lapsingStep() {
  const a = lead();
  const parent = await a.plan(["Lapsing step", "Other step"]);
  const ref = await childRef(parent, "Lapsing step");
  await claim(ref);
  await ok(a, "start", { task: "Lapsing step" });
  return { a, ref };
}

test("a step whose renewal cannot be told from a lapse stays in progress", async () => {
  const { a, ref } = await lapsingStep();
  // Renewed from a terminal: the plugin sees no claim, so only what was owed goes.
  await kata(["claim", ref, "--ttl", "5h", "--json"]);
  fault.skew = PAST;
  fault.throttled = args => args[0] === "close" && args[1] === ref;
  await call(a, "done", { task: "Lapsing step", ...proof });
  expect(await view(a)).toContain("[/] Lapsing step");
});

test("a lapsed step claimed again and handed to a subagent is in progress again", async () => {
  const { a, ref } = await lapsingStep();
  fault.skew = PAST;
  await ok(a, "start", { task: "Other step" });
  fault.skew = undefined;
  await shellClaim(a, ref);
  await a.view();
  await a.delegates.apply(a.started("worker", 'Work "Lapsing step"'));
  expect(a.delegates.agent("worker")!.ref).toBe(ref);
  expect(await view(a)).toContain("[/] Lapsing step");
});

test("a ledger handed over for one session is not used by another", async () => {
  const { a } = await onTicket();
  const b = lead();
  b.core.session.adoptTimedClaims(a.core.session.timedClaims());
  await b.core.session.start(b.ctx);
  expect(b.core.session.timedClaims()?.marks).toBeUndefined();
});

test("a release still waiting for project names at a /reload is replayed by the next instance", async () => {
  const { a, ticket } = await onTicket();
  expect((await run(["unassign", ticket], cwd)).code).toBe(0);
  const hold = Promise.withResolvers<void>(), reached = Promise.withResolvers<void>();
  let held = false;
  fault.holding = async args => { if (args[0] === "projects" && !held) { held = true; reached.resolve(); await hold.promise; } };
  const releasing = a.core.tools.result(a.ctx, { shell: { command: `kata close pr#abcd --done; kata unassign ${ticket}`, cwd }, content: "", isError: false, details: { exitCode: 0 } });
  await reached.promise;
  const handed = a.core.session.timedClaims(), events = a.core.tools.unfinished(a.id).map(event => ({ ...event }));
  const b = lead({ entries: a.entries, id: a.id });
  b.core.session.adoptTimedClaims(handed);
  await b.core.session.start(b.ctx, undefined);
  for (const event of events) await b.core.tools.result(b.ctx, event);
  expect(await view(b)).not.toContain("expired");
  hold.resolve();
  await releasing;
});

test("a bare-id claim released before its step ran makes no mark", async () => {
  const ticket = await ticketRef("Claimed by its short id"), short = ticket.split("#")[1]!;
  const a = lead();
  await a.view();
  const hold = Promise.withResolvers<void>(), reached = Promise.withResolvers<void>();
  let held = false;
  fault.holding = async args => { if (args[0] === "show" && !held) { held = true; reached.resolve(); await hold.promise; } };
  const busy = a.core.todo.apply(a.ctx, "init" as never, { items: [`${await ticketRef("Planned ticket")}: Busy step`] });
  await reached.promise;
  const result = (command: string) => a.core.tools.result(a.ctx, { shell: { command, cwd }, content: "", isError: false, details: { exitCode: 0 } });
  await claim(ticket);
  await result(`kata claim ${short} --ttl 1h`);
  await kata(["unassign", ticket, "--json"]);
  await result(`kata unassign ${short}`);
  hold.resolve();
  await busy;
  await a.core.tools.idle(5000);
  expect(await view(a)).not.toContain("expired");
});
