import { expect, test } from "bun:test";
import { LIMITS } from "../../core/limits";
import { claimPending } from "../support/kata-errors";
import { delegatesFixture } from "./delegates-fixture";
import { delegateKeys, sessionParentKeys } from "../../core/model";
import type { ToolResult } from "../../core/ref-learning";
const DELEGATE = delegateKeys("omp"), SESSION = sessionParentKeys("omp");

// Delegate claims: expired and swept claims, unassigns by a person, owner changes during a rollback, and the lead's TTL.
const { kata, show, sweptClaim, labels, fault, lead, LEAD, childRef, resume, withSnapshot, reportsOf, deleteIssue, savedDelegates, sessionParents } = delegatesFixture();

const DELEGATE_KEYS = [DELEGATE.subagent, SESSION.session, DELEGATE.status, DELEGATE.parentAgent];
const expectNoDelegateKeys = (metadata: Record<string, unknown>) => { for (const key of DELEGATE_KEYS) expect(metadata[key]).toBeUndefined(); };
const sameDeadline = (a: number, b: number) => Math.abs(a - b) < 10_000;

test("a rollback whose saved work.attention is a value Kata 0.24 refuses unsets it and restores the rest", async () => {
  const a = lead(); const parent = await a.plan(["Build the chi widget", "Lead step"]);
  const ref = await childRef(parent, "Build the chi widget");
  const before = await show(ref);
  await a.delegates.apply(a.started("chi", "Build the chi widget"));
  expect((await show(ref)).issue.metadata["work.attention"]).toBe("ok");
  // An older Kata stored any string: the restore point, not the issue, carries the legacy value.
  const cut = withSnapshot(a.entries, record => { record.restore.meta["work.attention"] = "waiting"; });
  const b = await resume(a, { entries: cut });
  await b.view();
  const view = await show(ref);
  expect(view.issue.metadata["work.attention"]).toBeUndefined();
  expect(view.issue.metadata["todo.status"]).toEqual(before.issue.metadata["todo.status"]);
  expect(view.issue.metadata.teammate).toEqual(before.issue.metadata.teammate);
  expect(view.issue.metadata[DELEGATE.subagent]).toBeUndefined();
});

test("a delegate whose claim expired while it ran has its idle rollback finish: the issue is claimed again and the delegate's keys clear", async () => {
  const a = lead(); const parent = await a.plan(["Build the omega widget", "Lead step"]);
  const ref = await childRef(parent, "Build the omega widget");
  await a.delegates.apply(a.started("omega", "Build the omega widget"));
  await sweptClaim(ref);
  await a.delegates.apply({ type: "exited", id: "omega", outcome: "ended" });
  const view = await show(ref);
  expectNoDelegateKeys(view.issue.metadata);
  expect(view.issue.metadata.teammate).toBe(LEAD);
  expect(await a.delegated("Build the omega widget")).toBe(false);
});

test("a delegate whose claim expired while it ran has its hand back finish: needs-review, needs-human, the delegate's keys clear", async () => {
  const a = lead(); const parent = await a.plan(["Build the digamma widget", "Lead step"]);
  const ref = await childRef(parent, "Build the digamma widget");
  await a.delegates.apply(a.started("digamma", "Build the digamma widget"));
  await a.delegates.apply({ type: "ranTool", id: "digamma" });
  await sweptClaim(ref);
  await a.delegates.apply({ type: "exited", id: "digamma", outcome: "completed" });
  const view = await show(ref);
  expect(labels(view)).toContain("needs-review");
  expect(view.issue.metadata).toMatchObject({ teammate: LEAD, "todo.status": "pending", "work.attention": "needs-human" });
  expect(view.issue.metadata[DELEGATE.subagent]).toBeUndefined();
  expect(await a.delegated("Build the digamma widget")).toBe(false);
});

test("a delegate's idle rollback does not undo a person's deliberate unassign, and the delegate keys clear", async () => {
  const a = lead(); const parent = await a.plan(["Build the zeta widget", "Lead step"]);
  const ref = await childRef(parent, "Build the zeta widget");
  await kata(["meta", "set", ref, "work.attention_msg", "hand-written note", "--json"]);
  const before = await show(ref);
  await a.delegates.apply(a.started("zeta", "Build the zeta widget"));
  await kata(["unassign", ref, "--json"]);
  await a.delegates.apply({ type: "exited", id: "zeta", outcome: "ended" });
  const view = await show(ref);
  expect(view.issue.owner ?? null).toBeNull();
  expect(view.issue.metadata["work.attention"]).toBe("ok");
  expectNoDelegateKeys(view.issue.metadata);
  expect(view.issue.metadata.teammate).toBe(LEAD);
  expect(view.issue.metadata["todo.status"]).toEqual(before.issue.metadata["todo.status"]);
  expect(view.issue.metadata["work.attention_msg"]).toBe("hand-written note");
  expect(a.core.session.owes()).toBe(false);
  const again = await a.core.todo.apply(a.ctx, "start", { task: "Build the zeta widget" });
  expect(again.failed, again.text).toBeUndefined();
});

test("a rollback retried after a person assigned the issue to someone else leaves that claim", async () => {
  const a = lead(); const parent = await a.plan(["Build the ypsilon widget", "Lead step"]);
  const ref = await childRef(parent, "Build the ypsilon widget");
  // Unowned when the delegate starts, so the delegate's claim is one its rollback owes a release.
  await kata(["unassign", ref, "--json"]);
  await a.delegates.apply(a.started("ypsilon", "Build the ypsilon widget"));
  fault.failing = args => args[0] === "unassign";
  await a.delegates.apply({ type: "exited", id: "ypsilon", outcome: "ended" });
  fault.failing = undefined;
  await kata(["assign", ref, "later-actor", "--json"]);
  await a.view();
  const view = await show(ref);
  expect(view.issue.owner).toBe("later-actor");
  expect(view.issue.metadata[DELEGATE.subagent]).toBeUndefined();
  expect(a.core.session.owes()).toBe(false);
});

test("a rollback's claim re-time the hub did not confirm throws, and the next settle finds the claim timed", async () => {
  const a = lead(); const { ref, expires } = await leadClaim(a, "Build the pending widget");
  await a.delegates.apply(a.started("pending", "Build the pending widget"));
  let refused = 0;
  fault.refuse = async args => {
    if (args[0] !== "claim" || !args.includes("--ttl")) return undefined;
    refused++; fault.refuse = undefined;
    await kata([...args, "--json"]);
    return claimPending();
  };
  await a.delegates.apply({ type: "exited", id: "pending", outcome: "ended" });
  expect(refused).toBe(1);
  expect(a.core.session.owes()).toBe(true);
  await a.view();
  expect(sameDeadline(Date.parse((await show(ref)).issue.assignment_expires_on), expires)).toBe(true);
  expect(a.core.session.owes()).toBe(false);
});

test("a delegate's hand back does not undo a person's deliberate unassign, and the delegate keys clear", async () => {
  const a = lead(); const parent = await a.plan(["Build the eta widget", "Lead step"]);
  const ref = await childRef(parent, "Build the eta widget");
  await a.delegates.apply(a.started("eta", "Build the eta widget"));
  await a.delegates.apply({ type: "ranTool", id: "eta" });
  await kata(["unassign", ref, "--json"]);
  await a.delegates.apply({ type: "exited", id: "eta", outcome: "completed" });
  const view = await show(ref);
  expect(view.issue.owner ?? null).toBeNull();
  expect(view.issue.metadata["work.attention"]).toBe("ok");
  expect(view.issue.metadata[DELEGATE.subagent]).toBeUndefined();
  expect(a.core.session.owes()).toBe(false);
});

test("another actor's claim after the sweep does not stall the settle and stays theirs", async () => {
  const a = lead(); const parent = await a.plan(["Build the theta widget", "Lead step"]);
  const ref = await childRef(parent, "Build the theta widget");
  await a.delegates.apply(a.started("theta", "Build the theta widget"));
  await sweptClaim(ref);
  await kata(["assign", ref, "later-actor", "--json"]);
  await a.delegates.apply({ type: "exited", id: "theta", outcome: "ended" });
  const view = await show(ref);
  expect(view.issue.owner).toBe("later-actor");
  expectNoDelegateKeys(view.issue.metadata);
  expect(a.core.session.owes()).toBe(false);
});

test("a delegate assigned a plan task its lead claimed with a TTL takes it over without the TTL, so the sweep never takes the claim back", async () => {
  const a = lead(); const parent = await a.plan(["Build the stigma widget", "Lead step"]);
  const ref = await childRef(parent, "Build the stigma widget");
  await kata(["claim", ref, "--ttl", "1m", "--json"]);
  expect((await show(ref)).issue.assignment_expires_on ?? null).not.toBeNull();
  await a.delegates.apply(a.started("stigma", "Build the stigma widget"));
  const view = (await show(ref)).issue;
  expect(view.metadata).toMatchObject({ teammate: "mate-stigma", [DELEGATE.subagent]: "stigma" });
  expect(view.owner).toBe("lead-actor");
  expect(view.assignment_expires_on ?? null).toBeNull();
});

test("a delegate's session adopts its assigned issue as its plan parent and drops a TTL the actor holds on it", async () => {
  const a = lead(); const parent = await a.plan(["Build the heta widget", "Lead step"]);
  const ref = await childRef(parent, "Build the heta widget");
  const delegate = a.delegate("heta");
  await a.delegates.apply(a.started("heta", "Build the heta widget"));
  // The assignment took the issue without a TTL; the actor puts one on it again before the delegate's session adopts it.
  await kata(["claim", ref, "--ttl", "1m", "--json"]);
  expect((await show(ref)).issue.assignment_expires_on ?? null).not.toBeNull();
  // The delegate's todo call names its session (the text is the no-issue message, unused here).
  await delegate.unassigned();
  const view = (await show(ref)).issue;
  expect(view.owner).toBe("lead-actor");
  expect(view.metadata[DELEGATE.subagent]).toBe("heta");
  expect(view.assignment_expires_on ?? null).toBeNull();
});

test("a delegate assigned a task whose lead claim is due within the margin gets no assign, and the claim is left to lapse", async () => {
  const a = lead(); const parent = await a.plan(["Build the san widget", "Lead step"]);
  const ref = await childRef(parent, "Build the san widget");
  await kata(["claim", ref, "--ttl", "1m", "--json"]);
  const calls: string[][] = [];
  fault.failing = args => { calls.push(args); return false; };
  // 50 s later by the core's clock: 10 s of the minute are left, inside the 15 s margin.
  fault.skew = 50_000;
  await a.delegates.apply(a.started("san", "Build the san widget"));
  fault.skew = undefined;
  expect(calls.filter(args => args[0] === "assign")).toEqual([]);
  const view = (await show(ref)).issue;
  expect(view.metadata[DELEGATE.subagent]).toBe("san");
  expect(view.assignment_expires_on ?? null).not.toBeNull();
});

test("a delegate assigned a swept issue ends the assignment claimed, ok, with the expiry message unset, and its rollback leaves it needs-human with the sweep's message", async () => {
  const a = lead(); const parent = await a.plan(["Build the qoppa widget", "Lead step"]);
  const ref = await childRef(parent, "Build the qoppa widget");
  await sweptClaim(ref);
  await a.delegates.apply(a.started("qoppa", "Build the qoppa widget"));
  const assigned = (await show(ref)).issue;
  expect(assigned.metadata[DELEGATE.subagent]).toBe("qoppa");
  expect(assigned.owner).toBe("lead-actor");
  expect(assigned.metadata["work.attention"]).toBe("ok");
  expect(assigned.metadata["work.attention_msg"]).toBeUndefined();
  await a.delegates.apply({ type: "exited", id: "qoppa", outcome: "ended" });
  const view = await show(ref);
  expect(view.issue.metadata["work.attention"]).toBe("needs-human");
  expect(view.issue.metadata["work.attention_msg"]).toBe("claim expired without hand-off");
  expect(view.issue.metadata[DELEGATE.subagent]).toBeUndefined();
});

test("a rollback whose owner changed after it read the issue is refused by Kata: the other actor's claim stays, and the next settle finishes", async () => {
  const a = lead(); const parent = await a.plan(["Build the sho widget", "Lead step"]);
  const ref = await childRef(parent, "Build the sho widget");
  // Unowned when the delegate starts, so the delegate's claim is one its rollback owes a release.
  await kata(["unassign", ref, "--json"]);
  await a.delegates.apply(a.started("sho", "Build the sho widget"));
  // Between the rollback's read and its unassign, another actor takes the claim.
  let taken = false;
  fault.holding = async args => { if (args[0] === "unassign" && !taken) { taken = true; await kata(["assign", ref, "later-actor", "--json"]); } };
  await a.delegates.apply({ type: "exited", id: "sho", outcome: "ended" });
  fault.holding = undefined;
  expect(taken).toBe(true);
  const refused = (await show(ref)).issue;
  expect(refused.owner).toBe("later-actor");
  expect(refused.metadata[DELEGATE.subagent]).toBe("sho");
  expect(a.core.session.owes()).toBe(true);
  await a.view();
  const view = (await show(ref)).issue;
  expect(view.owner).toBe("later-actor");
  expectNoDelegateKeys(view.metadata);
  expect(a.core.session.owes()).toBe(false);
});

async function leadClaim(a: ReturnType<typeof lead>, title: string) {
  const parent = await a.plan([title, "Lead step"]);
  const ref = await childRef(parent, title);
  await kata(["claim", ref, "--ttl", "2h", "--json"]);
  const before = (await show(ref)).issue;
  expect(before.owner).toBe("lead-actor");
  expect(before.assignment_expires_on).toBeTruthy();
  return { ref, expires: Date.parse(before.assignment_expires_on) };
}

test("an idle delegate's rollback re-times the lead's claim to the deadline it had before the assignment", async () => {
  const a = lead(); const { ref, expires } = await leadClaim(a, "Build the stigma widget");
  await a.delegates.apply(a.started("stigma", "Build the stigma widget"));
  const assigned = (await show(ref)).issue;
  expect(assigned.owner).toBe("lead-actor");
  expect(assigned.assignment_expires_on).toBeFalsy();
  await a.delegates.apply({ type: "exited", id: "stigma", outcome: "ended" });
  const view = await show(ref);
  expect(view.issue.owner).toBe("lead-actor");
  expect(sameDeadline(Date.parse(view.issue.assignment_expires_on), expires)).toBe(true);
  expect(view.issue.metadata[DELEGATE.subagent]).toBeUndefined();
});

test("a rollback releases the delegate's keys before it re-times the lead's claim, and gives the re-time its own bounded wait", async () => {
  const a = lead(); const { ref } = await leadClaim(a, "Build the san widget");
  await a.delegates.apply(a.started("san", "Build the san widget"));
  let keysWhenClaimed: unknown = "unread"; const waited: Record<string, number> = {};
  fault.holding = async (args, opts) => {
    if (args[0] === "show" && waited.claim === undefined) waited.show = opts.timeout;
    if (args[0] !== "claim" || !args.includes("--ttl")) return;
    waited.claim = opts.timeout;
    keysWhenClaimed = (await show(ref)).issue.metadata[DELEGATE.subagent];
  };
  await a.delegates.apply({ type: "exited", id: "san", outcome: "ended" });
  expect(keysWhenClaimed).toBeUndefined();
  expect(waited.claim).toBe(LIMITS.claimMs);
  expect(waited.show).toBe(LIMITS.retimeMs);
});

test("a rollback's claim re-time waits 3 s past KATA_HTTP_TIMEOUT, whatever its length", async () => {
  const a = lead(); const { ref } = await leadClaim(a, "Build the sho widget");
  await a.delegates.apply(a.started("sho", "Build the sho widget"));
  let claim = 0, read = 0;
  fault.holding = async (args, opts) => {
    if (args[0] === "show" && !claim) read = opts.timeout;
    if (args[0] === "claim" && args.includes("--ttl")) claim = opts.timeout;
  };
  process.env.KATA_HTTP_TIMEOUT = "30s";
  try { await a.delegates.apply({ type: "exited", id: "sho", outcome: "ended" }); } finally { delete process.env.KATA_HTTP_TIMEOUT; }
  expect(claim).toBe(33_000);
  expect(read).toBe(LIMITS.httpWaitCapMs);
  expect((await show(ref)).issue.assignment_expires_on).toBeTruthy();
});

test("a rollback whose re-time fails has already cleared the delegate's keys, and the next settle re-times the claim", async () => {
  const a = lead(); const { ref, expires } = await leadClaim(a, "Build the tau widget");
  await a.delegates.apply(a.started("tau", "Build the tau widget"));
  let failed = 0;
  fault.failing = args => args[0] === "claim" && args.includes("--ttl") && ++failed === 1;
  await a.delegates.apply({ type: "exited", id: "tau", outcome: "ended" });
  expect(failed).toBe(1);
  const first = (await show(ref)).issue;
  expect(first.assignment_expires_on).toBeFalsy();
  expect(first.metadata[DELEGATE.subagent]).toBeUndefined();
  fault.failing = undefined;
  await a.view();
  expect(sameDeadline(Date.parse((await show(ref)).issue.assignment_expires_on), expires)).toBe(true);
  expect(a.core.session.owes()).toBe(false);
});

test("a rollback leaves unowned an issue a person unassigned after the rollback's first read, with the lead's deadline saved", async () => {
  const a = lead(); const { ref } = await leadClaim(a, "Build the nu widget");
  await a.delegates.apply(a.started("nu", "Build the nu widget"));
  // The person's unassign lands once the teammate is back, before the read the re-time checks the owner on.
  let wrote = false, unassigned = false;
  fault.holding = async args => {
    if (args[0] === "meta" && args[3] === "teammate") wrote = true;
    else if (wrote && !unassigned && args[0] === "show") { unassigned = true; await kata(["unassign", ref, "--json"]); }
  };
  await a.delegates.apply({ type: "exited", id: "nu", outcome: "ended" });
  fault.holding = undefined;
  expect(unassigned).toBe(true);
  const view = (await show(ref)).issue;
  expect(view.owner ?? null).toBeNull();
  expect(view.metadata[DELEGATE.subagent]).toBeUndefined();
  expect(a.core.session.owes()).toBe(false);
});

test("a rollback does not shorten a claim the lead renewed with a TTL while the delegate ran", async () => {
  const a = lead(); const { ref } = await leadClaim(a, "Build the xi widget");
  await a.delegates.apply(a.started("xi", "Build the xi widget"));
  // The renewal is not seen by the plugin here (a host that feeds no claims), so the claim keeps its new deadline.
  await kata(["claim", ref, "--ttl", "3h", "--json"]);
  const renewed = Date.parse((await show(ref)).issue.assignment_expires_on);
  await a.delegates.apply({ type: "exited", id: "xi", outcome: "ended" });
  const view = (await show(ref)).issue;
  expect(view.owner).toBe("lead-actor");
  expect(Date.parse(view.assignment_expires_on)).toBe(renewed);
  expect(view.metadata[DELEGATE.subagent]).toBeUndefined();
});

for (const spelling of ["qualified", "short"] as const) test(`a renewal the claim hook drops the TTL of, named by its ${spelling} ref, becomes the deadline an idle delegate's rollback gives back`, async () => {
  const a = lead(); const { ref, expires } = await leadClaim(a, `Build the omicron ${spelling} widget`);
  await a.delegates.apply(a.started("omicron", `Build the omicron ${spelling} widget`));
  await kata(["claim", ref, "--ttl", "3h", "--json"]);
  const renewed = Date.parse((await show(ref)).issue.assignment_expires_on);
  expect(renewed - expires).toBeGreaterThan(50 * 60_000);
  const named = spelling === "short" ? ref.split("#")[1] : ref;
  await toolResult(a, { shell: { command: `kata claim ${named} --ttl 3h` }, isError: false, details: { exitCode: 0 } });
  expect((await show(ref)).issue.assignment_expires_on).toBeFalsy();
  await a.delegates.apply({ type: "exited", id: "omicron", outcome: "ended" });
  const view = (await show(ref)).issue;
  expect(sameDeadline(Date.parse(view.assignment_expires_on), renewed)).toBe(true);
  expect(view.metadata[DELEGATE.subagent]).toBeUndefined();
});

// A tool result waits only so long for its Kata steps and leaves them running: the reads that follow one wait for them to end.
const toolResult = async (a: ReturnType<typeof lead>, event: ToolResult) => {
  await a.core.tools.result(a.ctx, event);
  await a.core.tools.idle(8000);
};
// Codex hands the hook a claim's output text and no exit code (`exitCode: null`): only Kata's own success line proves it took.
const textOnly = (a: ReturnType<typeof lead>, command: string, content: string) =>
  toolResult(a, { shell: { command }, content, details: { exitCode: null } });

const spyAssigns = () => { const seen: string[][] = []; fault.refuse = args => { if (args[0] === "assign") seen.push(args); return undefined; }; return seen; };

for (const [name, text] of [
  ["a conflict (exit 5)", "ERR claim conflict: issue is already assigned to lead-actor\nHint: choose another issue, or omit --if-unowned only for a deliberate retry\n"],
  ["an invalid TTL (exit 2)", 'ERR claim usage: invalid argument "zz" for "--ttl" flag: invalid duration "zz"\n'],
  ["a daemon that was unavailable", "ERR claim daemon_unavailable: could not reach the Kata daemon\n"],
  ["an answer that names no claim", "error: something else\n"],
] as const) test(`a text-only claim result that shows ${name} leaves the claim's expiry alone`, async () => {
  const a = lead(); const { ref, expires } = await leadClaim(a, "Build the refused widget");
  const assigns = spyAssigns();
  await textOnly(a, `kata claim ${ref} --if-unowned --ttl 2h --agent`, text);
  expect(assigns).toEqual([]);
  const view = (await show(ref)).issue;
  expect(Date.parse(view.assignment_expires_on)).toBe(expires);
  expect(view.owner).toBe("lead-actor");
});

test("a text-only claim result that carries Kata's success line for the ref drops the renewed expiry", async () => {
  const a = lead(); const { ref } = await leadClaim(a, "Build the renewed widget");
  await kata(["claim", ref, "--ttl", "3h", "--json"]);
  await textOnly(a, `kata claim ${ref} --ttl 3h --agent`, `OK claim ${ref.split("#")[1]}\nIssue: ${ref.split("#")[1]} Build the renewed widget\nStatus: open\n`);
  expect((await show(ref)).issue.assignment_expires_on).toBeFalsy();
});

const shortOf = (ref: string) => ref.split("#")[1];
for (const [name, answer] of [
  ["Kata's no-op line for a claim the actor already holds", (ref: string) => `${shortOf(ref)} already assigned to lead-actor (no-op)\n`],
  ["the --json answer", (ref: string) => `${JSON.stringify({ kata_api_version: 1, issue: { short_id: shortOf(ref), qualified_id: ref, status: "open" } })}\n`],
] as const) test(`a text-only claim result that is ${name} drops the renewed expiry`, async () => {
  const a = lead(); const { ref } = await leadClaim(a, "Build the held widget");
  await kata(["claim", ref, "--ttl", "3h", "--json"]);
  await textOnly(a, `kata claim ${ref} --ttl 3h`, answer(ref));
  expect((await show(ref)).issue.assignment_expires_on).toBeFalsy();
});

test("one refused claim in a command does not hide the other claim's success", async () => {
  const a = lead();
  const parent = await a.plan(["Build the refused first widget", "Build the renewed second widget"]);
  const held = await childRef(parent, "Build the refused first widget"), renewed = await childRef(parent, "Build the renewed second widget");
  await kata(["claim", held, "--ttl", "2h", "--json"]);
  const expires = Date.parse((await show(held)).issue.assignment_expires_on);
  await kata(["claim", renewed, "--ttl", "3h", "--json"]);
  const assigns = spyAssigns();
  await textOnly(a, `kata claim ${held} --if-unowned --agent; kata claim ${renewed} --ttl 3h --agent`, `ERR claim conflict: issue is already assigned to lead-actor\nOK claim ${shortOf(renewed)}\nIssue: ${shortOf(renewed)} Build the renewed second widget\n`);
  expect(assigns.map(args => args[1])).toEqual([renewed]);
  expect(Date.parse((await show(held)).issue.assignment_expires_on)).toBe(expires);
  expect((await show(renewed)).issue.assignment_expires_on).toBeFalsy();
});

test("a refused claim of a short id is not proven by another project's success line for the same short id", async () => {
  const a = lead(); const { ref, expires } = await leadClaim(a, "Build the lookalike widget");
  const assigns = spyAssigns();
  const short = shortOf(ref);
  await textOnly(a, `kata claim other#${short} --agent; kata claim ${short} --if-unowned --agent`, `OK claim ${short}\nERR claim conflict: issue is already assigned to lead-actor\n`);
  expect(assigns).toEqual([]);
  expect(Date.parse((await show(ref)).issue.assignment_expires_on)).toBe(expires);
});

test("a rollback with a deadline saved leaves a claim another actor took during the run, and the settle finishes", async () => {
  const a = lead(); const { ref } = await leadClaim(a, "Build the pi widget");
  await a.delegates.apply(a.started("pi", "Build the pi widget"));
  await kata(["assign", ref, "later-actor", "--json"]);
  const taken = (await show(ref)).issue;
  await a.delegates.apply({ type: "exited", id: "pi", outcome: "ended" });
  const view = (await show(ref)).issue;
  expect(view.owner).toBe("later-actor");
  expect(view.assignment_expires_on ?? null).toEqual(taken.assignment_expires_on ?? null);
  expect(view.metadata[DELEGATE.subagent]).toBeUndefined();
  expect(a.core.session.owes()).toBe(false);
});

test("a hand back after a timed lead claim leaves the claim untimed", async () => {
  const a = lead(); const { ref } = await leadClaim(a, "Build the rho widget");
  await a.delegates.apply(a.started("rho", "Build the rho widget"));
  await a.delegates.apply({ type: "ranTool", id: "rho" });
  await a.delegates.apply({ type: "exited", id: "rho", outcome: "completed" });
  const view = (await show(ref)).issue;
  expect(view.owner).toBe("lead-actor");
  expect(view.assignment_expires_on).toBeFalsy();
  expect(view.metadata[DELEGATE.subagent]).toBeUndefined();
});

test("a rollback after the lead's deadline passed during the run re-times the claim to a short one, not the lapsed deadline", async () => {
  const a = lead(); const { ref, expires } = await leadClaim(a, "Build the qoppa2 widget");
  await a.delegates.apply(a.started("qoppa", "Build the qoppa2 widget"));
  fault.skew = 3 * 3_600_000;
  await a.delegates.apply({ type: "exited", id: "qoppa", outcome: "ended" });
  fault.skew = undefined;
  const view = await show(ref);
  expect(view.issue.owner).toBe("lead-actor");
  const left = Date.parse(view.issue.assignment_expires_on) - Date.now();
  expect(left).toBeGreaterThan(LIMITS.retimeMinS * 1000 / 2);
  expect(left).toBeLessThanOrEqual(LIMITS.retimeMinS * 1000 + 5_000);
  expect(expires - Date.parse(view.issue.assignment_expires_on)).toBeGreaterThan(3_600_000);
});

test("a renewal that lands while the assignment drops the claim's TTL becomes the deadline an idle delegate's rollback gives back", async () => {
  const a = lead(); const { ref, expires } = await leadClaim(a, "Build the koppa widget");
  // The renewal lands after the assignment's first read of the issue, before the read the TTL drop checks the claim on.
  let shows = 0;
  fault.holding = async args => { if (args[0] === "show" && args.includes(ref) && ++shows === 2) await kata(["claim", ref, "--ttl", "3h", "--json"]); };
  await a.delegates.apply(a.started("koppa", "Build the koppa widget"));
  fault.holding = undefined;
  expect(shows).toBeGreaterThanOrEqual(2);
  const renewed = (await show(ref)).issue;
  expect(renewed.assignment_expires_on).toBeFalsy();
  await a.delegates.apply({ type: "exited", id: "koppa", outcome: "ended" });
  const view = (await show(ref)).issue;
  expect(view.owner).toBe("lead-actor");
  expect(Date.parse(view.assignment_expires_on) - expires).toBeGreaterThan(50 * 60_000);
  expect(view.metadata[DELEGATE.subagent]).toBeUndefined();
});

// The issue changes after the assignment's first read and before the read the TTL drop checks the claim on.
async function assignAfterChange(title: string, id: string, change: (ref: string) => Promise<unknown>) {
  const a = lead(); const { ref } = await leadClaim(a, title);
  const before = (await show(ref)).issue.metadata;
  let shows = 0;
  fault.holding = async args => { if (args[0] === "show" && args.includes(ref) && ++shows === 2) await change(ref); };
  await a.delegates.apply(a.started(id, title));
  fault.holding = undefined;
  return { before, view: (await show(ref)).issue };
}

test("an assignment is refused, and writes nothing, when another teammate's marker lands while the claim's TTL is dropped", async () => {
  const { before, view } = await assignAfterChange("Build the stigma widget", "stigma", ref => kata(["meta", "set", ref, "teammate", "other-mate", "--json"]));
  expect(view.metadata).toEqual({ ...before, teammate: "other-mate" });
  expect(view.assignment_expires_on).toBeTruthy();
});

test("an assignment is refused, with no delegate keys left, when a person assigns the issue away while the claim's TTL is dropped", async () => {
  const { before, view } = await assignAfterChange("Build the san2 widget", "san2", ref => kata(["assign", ref, "someone-else", "--json"]));
  expect(view.owner).toBe("someone-else");
  expect(view.metadata).toEqual(before);
});

test("an assignment is refused, with no delegate keys left, when someone closes the issue while the claim's TTL is dropped", async () => {
  const { before, view } = await assignAfterChange("Build the pyxis widget", "pyxis", ref => kata(["close", ref, "--done", "--message", "closed by a person while the delegate was assigned", "--test", "true", "--json"]));
  expect(view.status).toBe("closed");
  expect(view.metadata[DELEGATE.subagent]).toBeUndefined();
  expect(view.metadata.teammate).toBe(before.teammate);
});

test("a write between the rollback's read and its re-time makes the revision check throw, and the next settle does not re-time again", async () => {
  const a = lead(); const { ref } = await leadClaim(a, "Build the sho widget");
  await a.delegates.apply(a.started("sho2", "Build the sho widget"));
  let claims = 0, wrote = false;
  fault.holding = async args => {
    if (args[0] !== "claim" || !args.includes("--ttl")) return;
    claims++;
    if (!wrote) { wrote = true; await kata(["meta", "set", ref, "note", "a person's write", "--json"]); }
  };
  await a.delegates.apply({ type: "exited", id: "sho2", outcome: "ended" });
  expect(claims).toBe(1);
  expect((await show(ref)).issue.metadata[DELEGATE.subagent]).toBeUndefined();
  await a.view();
  fault.holding = undefined;
  expect(claims).toBe(1);
  const view = (await show(ref)).issue;
  expect(view.assignment_expires_on).toBeTruthy();
  expect(a.core.session.owes()).toBe(false);
});

test("a rollback re-time whose claim is refused as already claimed throws, and the next settle finds the claim owned and timed and does nothing", async () => {
  const a = lead(); const { ref } = await leadClaim(a, "Build the vex widget");
  await a.delegates.apply(a.started("vex", "Build the vex widget"));
  let claims = 0;
  fault.refuse = async args => {
    if (args[0] !== "claim" || !args.includes("--ttl")) return undefined;
    claims++; fault.refuse = undefined;
    await kata([...args, "--json"]);
    return { code: 5, stdout: "", stderr: '{"error":{"kind":"conflict","code":"already_claimed","message":"issue is already claimed","exit_code":5}}\n' };
  };
  await a.delegates.apply({ type: "exited", id: "vex", outcome: "ended" });
  expect(claims).toBe(1);
  expect(a.core.session.owes()).toBe(true);
  fault.holding = async args => { if (args[0] === "claim" && args.includes("--ttl")) claims++; };
  await a.view();
  fault.holding = undefined;
  expect(claims).toBe(1);
  const issue = (await show(ref)).issue;
  expect(issue.owner).toBe("lead-actor");
  expect(issue.assignment_expires_on).toBeTruthy();
  expect(a.core.session.owes()).toBe(false);
});

test("a retried re-time does nothing once another delegate holds the issue", async () => {
  const a = lead(); const { ref } = await leadClaim(a, "Build the rho widget");
  await a.delegates.apply(a.started("rho", "Build the rho widget"));
  fault.failing = args => args[0] === "claim" && args.includes("--ttl");
  await a.delegates.apply({ type: "exited", id: "rho", outcome: "ended" });
  fault.failing = undefined;
  expect((await show(ref)).issue.assignment_expires_on).toBeFalsy();
  // Another delegate works the issue under the claim as it stands.
  await kata(["meta", "set", ref, DELEGATE.subagent, "other-delegate", "--json"]);
  let claims = 0;
  fault.holding = async args => { if (args[0] === "claim" && args.includes("--ttl")) claims++; };
  await a.view();
  fault.holding = undefined;
  expect(claims).toBe(0);
  expect((await show(ref)).issue.assignment_expires_on).toBeFalsy();
});

const FOLDER_A = "/tmp/claim-twin-a";
test("a refused claim is not proven by another folder's success line for the same bare short id", async () => {
  const a = lead(); const { ref, expires } = await leadClaim(a, "Build the twin widget");
  const assigns = spyAssigns();
  const short = shortOf(ref);
  await textOnly(a, `(cd ${FOLDER_A} && kata claim ${short} --agent); kata claim ${short} --if-unowned --agent`, `OK claim ${short}\nERR claim conflict: issue is already assigned to lead-actor\n`);
  expect(assigns).toEqual([]);
  expect(Date.parse((await show(ref)).issue.assignment_expires_on)).toBe(expires);
});

test("a qualified success line proves a bare claim whose twin is qualified for another project", async () => {
  const a = lead(); const { ref } = await leadClaim(a, "Build the qualified twin widget");
  await kata(["claim", ref, "--ttl", "3h", "--json"]);
  const short = shortOf(ref);
  await textOnly(a, `kata claim other#${short} --json; kata claim ${short} --ttl 3h --json`, `ERR claim not_found: no such issue\n${JSON.stringify({ kata_api_version: 1, issue: { short_id: short, qualified_id: ref, status: "open" }, changed: true })}\n`);
  expect((await show(ref)).issue.assignment_expires_on).toBeFalsy();
});

test("the same claim run twice from one folder is one issue: its success line proves it", async () => {
  const a = lead(); const { ref } = await leadClaim(a, "Build the retried widget");
  await kata(["claim", ref, "--ttl", "3h", "--json"]);
  const short = shortOf(ref);
  await textOnly(a, `kata claim ${short} --ttl 3h --agent; kata claim ${short} --ttl 3h --agent`, `OK claim ${short}\n`);
  expect((await show(ref)).issue.assignment_expires_on).toBeFalsy();
});

test("a qualified twin's success line does not prove a refused bare claim of the same short id", async () => {
  const a = lead(); const { ref, expires } = await leadClaim(a, "Build the qualified twin refused widget");
  const assigns = spyAssigns();
  const short = shortOf(ref);
  await textOnly(a, `kata claim ${ref} --json; kata claim ${short} --json`, `${JSON.stringify({ kata_api_version: 1, issue: { short_id: short, qualified_id: ref, status: "open" } })}\nERR claim conflict: issue is already assigned to someone-else\n`);
  expect(assigns.filter(args => args[1] !== ref)).toEqual([]);
  expect(Date.parse((await show(ref)).issue.assignment_expires_on)).toBe(expires);
});

test("a delegate that ran no tool but returned an answer has it posted once on its issue, then the issue is rolled back", async () => {
  const a = lead(); const parent = await a.plan(["Build the lone widget", "Lead step"]);
  const ref = await childRef(parent, "Build the lone widget");
  await a.delegates.apply(a.started("lone", "Build the lone widget"));
  await a.delegates.apply({ type: "reported", id: "lone", text: "The screenshot shows a clipped header." });
  await a.delegates.apply({ type: "exited", id: "lone", outcome: "completed" });
  await a.delegates.apply({ type: "exited", id: "lone", outcome: "completed" });
  const view = await show(ref);
  expect((view.comments ?? []).filter((c: any) => c.body.includes("clipped header"))).toHaveLength(1);
  expectNoDelegateKeys(view.issue.metadata);
  expect(view.issue.status).toBe("open");
});

test("a delegate that ran no tool and returned no answer, or only the host's wording, leaves no comment", async () => {
  const a = lead(); const parent = await a.plan(["Build the mute widget", "Build the echo widget", "Lead step"]);
  const mute = await childRef(parent, "Build the mute widget"), echo = await childRef(parent, "Build the echo widget");
  await a.delegates.apply(a.started("mute", "Build the mute widget"));
  await a.delegates.apply({ type: "reported", id: "mute", text: "  " });
  await a.delegates.apply({ type: "exited", id: "mute", outcome: "aborted" });
  await a.delegates.apply(a.started("echo", "Build the echo widget"));
  await a.delegates.apply({ type: "reported", id: "echo", text: "Failed: aborted", synthetic: true });
  await a.delegates.apply({ type: "exited", id: "echo", outcome: "aborted" });
  for (const ref of [mute, echo]) {
    const view = await show(ref);
    expect(view.comments ?? []).toHaveLength(0);
    expectNoDelegateKeys(view.issue.metadata);
  }
});

test("a held report of an earlier turn that stopped normally is posted when the run that follows it is restored as a never-ended abort", async () => {
  const a = lead(); const parent = await a.plan(["Build the lambda widget", "Lead step"]);
  const ref = await childRef(parent, "Build the lambda widget");
  await a.delegates.apply(a.started("lambda", "Build the lambda widget"));
  a.delegates.holdReport("lambda", "The earlier turn's complete answer.");
  const b = await resume(a);
  await b.view();
  const posted = (await reportsOf(ref)).map(c => c.body).join("\n");
  expect(posted).toContain("The earlier turn's complete answer.");
});

test("a late report of an earlier turn for a record whose issue is gone is dropped, not thrown", async () => {
  const a = lead(); const parent = await a.plan(["Build the mu widget", "Lead step"]);
  const ref = await childRef(parent, "Build the mu widget");
  await a.delegates.apply(a.started("mu", "Build the mu widget"));
  await a.delegates.apply({ type: "ranTool", id: "mu" });
  await a.delegates.apply({ type: "reported", id: "mu", text: "The run's own answer." });
  await a.delegates.apply({ type: "exited", id: "mu", outcome: "completed" });
  await deleteIssue(ref);
  await a.delegates.lateReport("mu", "An earlier turn's answer.");
});

test("a late report of an earlier turn for a record whose run is still waiting for a plan parent is held, and posted ahead of that run's report once there is one", async () => {
  const a = lead(); await a.view();
  fault.failing = args => args[0] === "create";
  await a.scout("nu-scout", "The run's own finding.");
  expect(await a.delegates.lateReport("nu-scout", "An earlier turn's finding.")).toBe(true);
  expect(savedDelegates(a.entries).map(r => r.earlier)).toEqual([[{ text: "An earlier turn's finding." }]]);
  fault.failing = undefined;
  const b = await resume(a);
  await b.view();
  const [parent] = await sessionParents("omp", a.id, true);
  const posted = (await reportsOf(parent.qualified_id)).map(c => c.body.slice(c.body.indexOf("\n\n") + 2));
  expect(posted).toEqual(["An earlier turn's finding.", "The run's own finding."]);
});

test("several held reports on a finished record are each a comment of their own, oldest first", async () => {
  const a = lead(); const parent = await a.plan(["Build the rho widget", "Lead step"]);
  const ref = await childRef(parent, "Build the rho widget");
  await a.delegates.apply(a.started("rho", "Build the rho widget"));
  await a.delegates.apply({ type: "ranTool", id: "rho" });
  await a.delegates.apply({ type: "exited", id: "rho", outcome: "completed" });
  for (const text of ["The first held answer.", "The second held answer."]) a.delegates.holdReport("rho", text);
  await a.core.session.settle(a.ctx);
  expect((await reportsOf(ref)).map(c => c.body.slice(c.body.indexOf("\n\n") + 2))).toEqual(["The first held answer.", "The second held answer."]);
  expect(a.store.get("rho")?.earlier).toBeUndefined();
});

test("a late report of an earlier turn for a settled record that never bound posts on the plan parent and leaves it a tracked record", async () => {
  const a = lead(); await a.view();
  a.store.put({ id: "xi", sessionId: "xi", leadSessionId: a.id, leadTeammate: LEAD, teammate: "mate-xi", state: "settled", exited: "completed", planRef: "demo#zz1", text: "" } as any);
  expect(await a.delegates.lateReport("xi", "An earlier turn's answer.")).toBe(true);
  const [parent] = await sessionParents("omp", a.id, true);
  expect(((await reportsOf(parent.qualified_id)).map(c => c.body).join("\n"))).toContain("An earlier turn's answer.");
  expect(a.store.get("xi")?.reportedOn).toBeUndefined();
});
