import { expect, test } from "bun:test";
import { NO_JOB } from "../core/kata-cli";
import { delegatesFixture } from "./delegates-fixture";

// Delegate claims: expired and swept claims, unassigns by a person, owner changes during a rollback, and the lead's TTL.
const { kata, show, sweptClaim, labels, fault, lead, LEAD, refOf, resume, savedDelegates, withSnapshot } = delegatesFixture();

test("a rollback whose saved work.attention is a value Kata 0.24 refuses unsets it and restores the rest", async () => {
  const a = lead(); const parent = await a.plan(["Build the chi widget", "Lead step"]);
  const ref = await refOf(parent, "Build the chi widget");
  const before = await show(ref);
  await a.delegates.apply(a.started("chi", "Build the chi widget"), NO_JOB);
  expect((await show(ref)).issue.metadata["work.attention"]).toBe("ok");
  // An older Kata stored any string: the restore point, not the issue, carries the legacy value.
  const cut = withSnapshot(a.entries, record => { record.state = "started"; delete record.ref; record.restore.meta["work.attention"] = "waiting"; });
  expect(savedDelegates(cut)).toMatchObject([{ id: "chi", restore: { meta: { "work.attention": "waiting" } } }]);
  const b = await resume(a, { entries: cut });
  await b.view();
  const view = await show(ref);
  expect(view.issue.metadata["work.attention"]).toBeUndefined();
  expect(view.issue.metadata["todo.status"]).toEqual(before.issue.metadata["todo.status"]);
  expect(view.issue.metadata.teammate).toEqual(before.issue.metadata.teammate);
  expect(view.issue.metadata["omp.subagent_id"]).toBeUndefined();
});

test("a delegate whose claim expired while it ran has its idle rollback finish: the issue is claimed again and the delegate's keys clear", async () => {
  const a = lead(); const parent = await a.plan(["Build the omega widget", "Lead step"]);
  const ref = await refOf(parent, "Build the omega widget");
  await a.delegates.apply(a.started("omega", "Build the omega widget"), NO_JOB);
  await sweptClaim(ref);
  await a.delegates.apply({ type: "exited", id: "omega", outcome: "ended" }, NO_JOB);
  const view = await show(ref);
  for (const key of ["omp.subagent_id", "omp.session_id", "omp.status", "omp.parent_agent_id"]) expect(view.issue.metadata[key]).toBeUndefined();
  expect(view.issue.metadata.teammate).toBe(LEAD);
  expect(await a.delegated("Build the omega widget")).toBe(false);
});

test("a delegate whose claim expired while it ran has its hand back finish: needs-review, needs-human, the delegate's keys clear", async () => {
  const a = lead(); const parent = await a.plan(["Build the digamma widget", "Lead step"]);
  const ref = await refOf(parent, "Build the digamma widget");
  await a.delegates.apply(a.started("digamma", "Build the digamma widget"), NO_JOB);
  await a.delegates.apply({ type: "ranTool", id: "digamma" }, NO_JOB);
  await sweptClaim(ref);
  await a.delegates.apply({ type: "exited", id: "digamma", outcome: "completed" }, NO_JOB);
  const view = await show(ref);
  expect(labels(view)).toContain("needs-review");
  expect(view.issue.metadata).toMatchObject({ teammate: LEAD, "todo.status": "pending", "work.attention": "needs-human" });
  expect(view.issue.metadata["omp.subagent_id"]).toBeUndefined();
  expect(await a.delegated("Build the digamma widget")).toBe(false);
});

test("a delegate's idle rollback does not undo a person's deliberate unassign, and the delegate keys clear", async () => {
  const a = lead(); const parent = await a.plan(["Build the zeta widget", "Lead step"]);
  const ref = await refOf(parent, "Build the zeta widget");
  await kata(["meta", "set", ref, "work.attention_msg", "hand-written note", "--json"]);
  const before = await show(ref);
  await a.delegates.apply(a.started("zeta", "Build the zeta widget"), NO_JOB);
  await kata(["unassign", ref, "--json"]);
  await a.delegates.apply({ type: "exited", id: "zeta", outcome: "ended" }, NO_JOB);
  const view = await show(ref);
  expect(view.issue.owner ?? null).toBeNull();
  expect(view.issue.metadata["work.attention"]).toBe("ok");
  for (const key of ["omp.subagent_id", "omp.session_id", "omp.status", "omp.parent_agent_id"]) expect(view.issue.metadata[key]).toBeUndefined();
  // The delegate's teammate and status do not stay behind: the lead starts the item again.
  expect(view.issue.metadata.teammate).toBe(LEAD);
  expect(view.issue.metadata["todo.status"]).toEqual(before.issue.metadata["todo.status"]);
  expect(view.issue.metadata["work.attention_msg"]).toBe("hand-written note");
  expect(a.core.session.owes()).toBe(false);
  const again = await a.core.todo.apply(a.ctx, "start", { task: "Build the zeta widget" }, NO_JOB);
  expect(again.isError, again.content[0].text).toBeUndefined();
});

test("a rollback retried after a person assigned the issue to someone else leaves that claim", async () => {
  const a = lead(); const parent = await a.plan(["Build the ypsilon widget", "Lead step"]);
  const ref = await refOf(parent, "Build the ypsilon widget");
  // Unowned when the delegate starts, so the delegate's claim is one its rollback owes a release.
  await kata(["unassign", ref, "--json"]);
  await a.delegates.apply(a.started("ypsilon", "Build the ypsilon widget"), NO_JOB);
  fault.failing = args => args[0] === "unassign";
  await a.delegates.apply({ type: "exited", id: "ypsilon", outcome: "ended" }, NO_JOB);
  fault.failing = undefined;
  await kata(["assign", ref, "later-actor", "--json"]);
  await a.view();
  const view = await show(ref);
  expect(view.issue.owner).toBe("later-actor");
  expect(view.issue.metadata["omp.subagent_id"]).toBeUndefined();
  expect(a.core.session.owes()).toBe(false);
});

test("a delegate's hand back does not undo a person's deliberate unassign, and the delegate keys clear", async () => {
  const a = lead(); const parent = await a.plan(["Build the eta widget", "Lead step"]);
  const ref = await refOf(parent, "Build the eta widget");
  await a.delegates.apply(a.started("eta", "Build the eta widget"), NO_JOB);
  await a.delegates.apply({ type: "ranTool", id: "eta" }, NO_JOB);
  await kata(["unassign", ref, "--json"]);
  await a.delegates.apply({ type: "exited", id: "eta", outcome: "completed" }, NO_JOB);
  const view = await show(ref);
  expect(view.issue.owner ?? null).toBeNull();
  expect(view.issue.metadata["work.attention"]).toBe("ok");
  expect(view.issue.metadata["omp.subagent_id"]).toBeUndefined();
  expect(a.core.session.owes()).toBe(false);
});

test("another actor's claim after the sweep does not stall the settle and stays theirs", async () => {
  const a = lead(); const parent = await a.plan(["Build the theta widget", "Lead step"]);
  const ref = await refOf(parent, "Build the theta widget");
  await a.delegates.apply(a.started("theta", "Build the theta widget"), NO_JOB);
  await sweptClaim(ref);
  await kata(["assign", ref, "later-actor", "--json"]);
  await a.delegates.apply({ type: "exited", id: "theta", outcome: "ended" }, NO_JOB);
  const view = await show(ref);
  expect(view.issue.owner).toBe("later-actor");
  for (const key of ["omp.subagent_id", "omp.session_id", "omp.status", "omp.parent_agent_id"]) expect(view.issue.metadata[key]).toBeUndefined();
  expect(a.core.session.owes()).toBe(false);
});

test("a rollback of a delegate assigned to a swept issue leaves it needs-human with the sweep's message", async () => {
  const a = lead(); const parent = await a.plan(["Build the koppa widget", "Lead step"]);
  const ref = await refOf(parent, "Build the koppa widget");
  await sweptClaim(ref);
  await a.delegates.apply(a.started("koppa", "Build the koppa widget"), NO_JOB);
  await a.delegates.apply({ type: "exited", id: "koppa", outcome: "ended" }, NO_JOB);
  const view = await show(ref);
  expect(view.issue.metadata["work.attention"]).toBe("needs-human");
  expect(view.issue.metadata["work.attention_msg"]).toBe("claim expired without hand-off");
  expect(view.issue.metadata["omp.subagent_id"]).toBeUndefined();
});

test("a delegate assigned a plan task its lead claimed with a TTL takes it over without the TTL, so the sweep never takes the claim back", async () => {
  const a = lead(); const parent = await a.plan(["Build the stigma widget", "Lead step"]);
  const ref = await refOf(parent, "Build the stigma widget");
  await kata(["claim", ref, "--ttl", "1m", "--json"]);
  expect((await show(ref)).issue.assignment_expires_on ?? null).not.toBeNull();
  await a.delegates.apply(a.started("stigma", "Build the stigma widget"), NO_JOB);
  const view = (await show(ref)).issue;
  expect(view.metadata).toMatchObject({ teammate: "mate-stigma", "omp.subagent_id": "stigma" });
  expect(view.owner).toBe("lead-actor");
  expect(view.assignment_expires_on ?? null).toBeNull();
});

test("a delegate's session adopts its assigned issue as its plan parent and drops a TTL the actor holds on it", async () => {
  const a = lead(); const parent = await a.plan(["Build the heta widget", "Lead step"]);
  const ref = await refOf(parent, "Build the heta widget");
  const delegate = a.delegate("heta");
  await a.delegates.apply(a.started("heta", "Build the heta widget"), NO_JOB);
  // The assignment took the issue without a TTL; the actor puts one on it again before the delegate's session adopts it.
  await kata(["claim", ref, "--ttl", "1m", "--json"]);
  expect((await show(ref)).issue.assignment_expires_on ?? null).not.toBeNull();
  // The delegate's todo call names its session (the text is the no-issue message, unused here).
  await delegate.unassigned();
  const view = (await show(ref)).issue;
  expect(view.owner).toBe("lead-actor");
  expect(view.metadata["omp.subagent_id"]).toBe("heta");
  expect(view.assignment_expires_on ?? null).toBeNull();
});

test("a delegate assigned a task whose lead claim is due within the margin gets no assign, and the claim is left to lapse", async () => {
  const a = lead(); const parent = await a.plan(["Build the san widget", "Lead step"]);
  const ref = await refOf(parent, "Build the san widget");
  await kata(["claim", ref, "--ttl", "1m", "--json"]);
  const calls: string[][] = [];
  fault.failing = args => { calls.push(args); return false; };
  // 50 s later by the plugin's clock: 10 s of the minute are left, inside the 15 s margin.
  const now = Date.now;
  Date.now = () => now() + 50_000;
  try { await a.delegates.apply(a.started("san", "Build the san widget"), NO_JOB); } finally { Date.now = now; }
  expect(calls.filter(args => args[0] === "assign")).toEqual([]);
  const view = (await show(ref)).issue;
  expect(view.metadata["omp.subagent_id"]).toBe("san");
  expect(view.assignment_expires_on ?? null).not.toBeNull();
});

test("a delegate assigned a swept issue ends the assignment claimed, ok, with the expiry message unset", async () => {
  const a = lead(); const parent = await a.plan(["Build the qoppa widget", "Lead step"]);
  const ref = await refOf(parent, "Build the qoppa widget");
  await sweptClaim(ref);
  await a.delegates.apply(a.started("qoppa", "Build the qoppa widget"), NO_JOB);
  const view = (await show(ref)).issue;
  expect(view.metadata["omp.subagent_id"]).toBe("qoppa");
  expect(view.owner).toBe("lead-actor");
  expect(view.metadata["work.attention"]).toBe("ok");
  expect(view.metadata["work.attention_msg"]).toBeUndefined();
});

test("a rollback whose owner changed after it read the issue is refused by Kata: the other actor's claim stays, and the next settle finishes", async () => {
  const a = lead(); const parent = await a.plan(["Build the sho widget", "Lead step"]);
  const ref = await refOf(parent, "Build the sho widget");
  // Unowned when the delegate starts, so the delegate's claim is one its rollback owes a release.
  await kata(["unassign", ref, "--json"]);
  await a.delegates.apply(a.started("sho", "Build the sho widget"), NO_JOB);
  // Between the rollback's read and its unassign, another actor takes the claim.
  let taken = false;
  fault.holding = async args => { if (args[0] === "unassign" && !taken) { taken = true; await kata(["assign", ref, "later-actor", "--json"]); } };
  await a.delegates.apply({ type: "exited", id: "sho", outcome: "ended" }, NO_JOB);
  fault.holding = undefined;
  expect(taken).toBe(true);
  const refused = (await show(ref)).issue;
  expect(refused.owner).toBe("later-actor");
  expect(refused.metadata["omp.subagent_id"]).toBe("sho");
  expect(a.core.session.owes()).toBe(true);
  await a.view();
  const view = (await show(ref)).issue;
  expect(view.owner).toBe("later-actor");
  for (const key of ["omp.subagent_id", "omp.session_id", "omp.status", "omp.parent_agent_id"]) expect(view.metadata[key]).toBeUndefined();
  expect(a.core.session.owes()).toBe(false);
});

test("a rollback from a restore point saved before attention_msg was captured leaves the message alone", async () => {
  const a = lead(); const parent = await a.plan(["Build the sampi widget", "Lead step"]);
  const ref = await refOf(parent, "Build the sampi widget");
  await a.delegates.apply(a.started("sampi", "Build the sampi widget"), NO_JOB);
  await kata(["meta", "set", ref, "work.attention_msg", "a person's note", "--json"]);
  const cut = withSnapshot(a.entries, record => { record.state = "started"; delete record.ref; delete record.restore.meta["work.attention_msg"]; });
  const b = await resume(a, { entries: cut });
  await b.view();
  const view = await show(ref);
  expect(view.issue.metadata["work.attention_msg"]).toBe("a person's note");
  expect(view.issue.metadata["omp.subagent_id"]).toBeUndefined();
});

// The lead's own claim with a 2 h TTL; the assignment of a delegate drops the TTL.
async function leadClaim(a: ReturnType<typeof lead>, title: string) {
  const parent = await a.plan([title, "Lead step"]);
  const ref = await refOf(parent, title);
  await kata(["claim", ref, "--ttl", "2h", "--json"]);
  const before = (await show(ref)).issue;
  expect(before.owner).toBe("lead-actor");
  expect(before.assignment_expires_on).toBeTruthy();
  return { ref, expires: Date.parse(before.assignment_expires_on) };
}

test("an idle delegate's rollback re-times the lead's claim to the deadline it had before the assignment", async () => {
  const a = lead(); const { ref, expires } = await leadClaim(a, "Build the stigma widget");
  await a.delegates.apply(a.started("stigma", "Build the stigma widget"), NO_JOB);
  const assigned = (await show(ref)).issue;
  expect(assigned.owner).toBe("lead-actor");
  expect(assigned.assignment_expires_on).toBeFalsy();
  await a.delegates.apply({ type: "exited", id: "stigma", outcome: "ended" }, NO_JOB);
  const view = await show(ref);
  expect(view.issue.owner).toBe("lead-actor");
  expect(Math.abs(Date.parse(view.issue.assignment_expires_on) - expires)).toBeLessThan(10_000);
  expect(view.issue.metadata["omp.subagent_id"]).toBeUndefined();
});

test("a rollback retried after its re-time failed still re-times the lead's claim", async () => {
  const a = lead(); const { ref, expires } = await leadClaim(a, "Build the san widget");
  await a.delegates.apply(a.started("san", "Build the san widget"), NO_JOB);
  let failed = 0;
  fault.failing = args => args[0] === "claim" && args.includes("--ttl") && ++failed === 1;
  await a.delegates.apply({ type: "exited", id: "san", outcome: "ended" }, NO_JOB);
  expect(failed).toBe(1);
  expect((await show(ref)).issue.assignment_expires_on).toBeFalsy();
  fault.failing = undefined;
  await a.view();
  const view = await show(ref);
  expect(Math.abs(Date.parse(view.issue.assignment_expires_on) - expires)).toBeLessThan(10_000);
  expect(view.issue.metadata["omp.subagent_id"]).toBeUndefined();
});

test("a rollback leaves unowned an issue a person unassigned after the rollback's first read, with the lead's deadline saved", async () => {
  const a = lead(); const { ref } = await leadClaim(a, "Build the nu widget");
  await a.delegates.apply(a.started("nu", "Build the nu widget"), NO_JOB);
  // The person's unassign lands once the teammate is back, before the read the re-time checks the owner on.
  let wrote = false, unassigned = false;
  fault.holding = async args => {
    if (args[0] === "meta" && args[3] === "teammate") wrote = true;
    else if (wrote && !unassigned && args[0] === "show") { unassigned = true; await kata(["unassign", ref, "--json"]); }
  };
  await a.delegates.apply({ type: "exited", id: "nu", outcome: "ended" }, NO_JOB);
  fault.holding = undefined;
  expect(unassigned).toBe(true);
  const view = (await show(ref)).issue;
  expect(view.owner ?? null).toBeNull();
  expect(view.metadata["omp.subagent_id"]).toBeUndefined();
  expect(a.core.session.owes()).toBe(false);
});

test("a rollback does not shorten a claim the lead renewed with a TTL while the delegate ran", async () => {
  const a = lead(); const { ref } = await leadClaim(a, "Build the xi widget");
  await a.delegates.apply(a.started("xi", "Build the xi widget"), NO_JOB);
  // The renewal is not seen by the plugin here (a host that feeds no claims), so the claim keeps its new deadline.
  await kata(["claim", ref, "--ttl", "3h", "--json"]);
  const renewed = Date.parse((await show(ref)).issue.assignment_expires_on);
  await a.delegates.apply({ type: "exited", id: "xi", outcome: "ended" }, NO_JOB);
  const view = (await show(ref)).issue;
  expect(view.owner).toBe("lead-actor");
  expect(Date.parse(view.assignment_expires_on)).toBe(renewed);
  expect(view.metadata["omp.subagent_id"]).toBeUndefined();
});

test("a renewal the claim hook drops the TTL of becomes the deadline an idle delegate's rollback gives back", async () => {
  const a = lead(); const { ref, expires } = await leadClaim(a, "Build the omicron widget");
  await a.delegates.apply(a.started("omicron", "Build the omicron widget"), NO_JOB);
  await kata(["claim", ref, "--ttl", "3h", "--json"]);
  const renewed = Date.parse((await show(ref)).issue.assignment_expires_on);
  expect(renewed - expires).toBeGreaterThan(50 * 60_000);
  await a.core.tools.result(a.ctx, { toolName: "bash", input: { command: `kata claim ${ref} --ttl 3h` }, isError: false, details: { exitCode: 0 } });
  expect((await show(ref)).issue.assignment_expires_on).toBeFalsy();
  await a.delegates.apply({ type: "exited", id: "omicron", outcome: "ended" }, NO_JOB);
  const view = (await show(ref)).issue;
  expect(Math.abs(Date.parse(view.assignment_expires_on) - renewed)).toBeLessThan(10_000);
  expect(view.metadata["omp.subagent_id"]).toBeUndefined();
});

test("a rollback with a deadline saved leaves a claim another actor took during the run, and the settle finishes", async () => {
  const a = lead(); const { ref } = await leadClaim(a, "Build the pi widget");
  await a.delegates.apply(a.started("pi", "Build the pi widget"), NO_JOB);
  await kata(["assign", ref, "later-actor", "--json"]);
  const taken = (await show(ref)).issue;
  await a.delegates.apply({ type: "exited", id: "pi", outcome: "ended" }, NO_JOB);
  const view = (await show(ref)).issue;
  expect(view.owner).toBe("later-actor");
  expect(view.assignment_expires_on ?? null).toEqual(taken.assignment_expires_on ?? null);
  expect(view.metadata["omp.subagent_id"]).toBeUndefined();
  expect(a.core.session.owes()).toBe(false);
});

test("a hand back after a timed lead claim leaves the claim untimed", async () => {
  const a = lead(); const { ref } = await leadClaim(a, "Build the rho widget");
  await a.delegates.apply(a.started("rho", "Build the rho widget"), NO_JOB);
  await a.delegates.apply({ type: "ranTool", id: "rho" }, NO_JOB);
  await a.delegates.apply({ type: "exited", id: "rho", outcome: "completed" }, NO_JOB);
  const view = (await show(ref)).issue;
  expect(view.owner).toBe("lead-actor");
  expect(view.assignment_expires_on).toBeFalsy();
  expect(view.metadata["omp.subagent_id"]).toBeUndefined();
});

test("a rollback after the lead's deadline passed during the run re-times the claim to about a minute", async () => {
  const a = lead(); const { ref } = await leadClaim(a, "Build the qoppa widget");
  await a.delegates.apply(a.started("qoppa", "Build the qoppa widget"), NO_JOB);
  const now = Date.now;
  Date.now = () => now() + 3 * 3_600_000;
  try { await a.delegates.apply({ type: "exited", id: "qoppa", outcome: "ended" }, NO_JOB); } finally { Date.now = now; }
  const view = await show(ref);
  expect(view.issue.owner).toBe("lead-actor");
  const left = Date.parse(view.issue.assignment_expires_on) - Date.now();
  expect(left).toBeGreaterThan(30_000);
  expect(left).toBeLessThanOrEqual(60_000 + 5_000);
});

test("a rollback from a restore point saved without the claim deadline leaves the claim untimed", async () => {
  const a = lead(); const { ref } = await leadClaim(a, "Build the heta widget");
  await a.delegates.apply(a.started("heta", "Build the heta widget"), NO_JOB);
  expect(savedDelegates(a.entries)[0].restore.expires).toBeTruthy();
  const cut = withSnapshot(a.entries, record => { record.state = "started"; delete record.ref; delete record.restore.expires; });
  const b = await resume(a, { entries: cut });
  await b.view();
  const view = await show(ref);
  expect(view.issue.owner).toBe("lead-actor");
  expect(view.issue.assignment_expires_on).toBeFalsy();
  expect(view.issue.metadata["omp.subagent_id"]).toBeUndefined();
});

test("a renewal that lands while the assignment drops the claim's TTL becomes the deadline an idle delegate's rollback gives back", async () => {
  const a = lead(); const { ref, expires } = await leadClaim(a, "Build the koppa widget");
  // The renewal lands after the assignment's first read of the issue, before the read the TTL drop checks the claim on.
  let shows = 0;
  fault.holding = async args => { if (args[0] === "show" && args.includes(ref) && ++shows === 2) await kata(["claim", ref, "--ttl", "3h", "--json"]); };
  await a.delegates.apply(a.started("koppa", "Build the koppa widget"), NO_JOB);
  fault.holding = undefined;
  expect(shows).toBeGreaterThanOrEqual(2);
  const renewed = (await show(ref)).issue;
  expect(renewed.assignment_expires_on).toBeFalsy();
  await a.delegates.apply({ type: "exited", id: "koppa", outcome: "ended" }, NO_JOB);
  const view = (await show(ref)).issue;
  expect(view.owner).toBe("lead-actor");
  expect(Date.parse(view.assignment_expires_on) - expires).toBeGreaterThan(50 * 60_000);
  expect(view.metadata["omp.subagent_id"]).toBeUndefined();
});

// The issue changes after the assignment's first read and before the read the TTL drop checks the claim on.
async function assignAfterChange(title: string, id: string, change: (ref: string) => Promise<unknown>) {
  const a = lead(); const { ref } = await leadClaim(a, title);
  const before = (await show(ref)).issue.metadata;
  let shows = 0;
  fault.holding = async args => { if (args[0] === "show" && args.includes(ref) && ++shows === 2) await change(ref); };
  await a.delegates.apply(a.started(id, title), NO_JOB);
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
  expect(view.metadata["omp.subagent_id"]).toBeUndefined();
  expect(view.metadata.teammate).toBe(before.teammate);
});

test("a write between the rollback's read and its re-time makes the revision check throw, and the next settle does not re-time again", async () => {
  const a = lead(); const { ref } = await leadClaim(a, "Build the sho widget");
  await a.delegates.apply(a.started("sho2", "Build the sho widget"), NO_JOB);
  let claims = 0, wrote = false;
  fault.holding = async args => {
    if (args[0] !== "claim" || !args.includes("--ttl")) return;
    claims++;
    if (!wrote) { wrote = true; await kata(["meta", "set", ref, "note", "a person's write", "--json"]); }
  };
  await a.delegates.apply({ type: "exited", id: "sho2", outcome: "ended" }, NO_JOB);
  expect(claims).toBe(1);
  expect((await show(ref)).issue.metadata["omp.subagent_id"]).toBe("sho2");
  await a.view();
  fault.holding = undefined;
  expect(claims).toBe(1);
  const view = (await show(ref)).issue;
  expect(view.assignment_expires_on).toBeTruthy();
  expect(view.metadata["omp.subagent_id"]).toBeUndefined();
  expect(a.core.session.owes()).toBe(false);
});

test("a renewal the agent made with the short id of the issue becomes the deadline an idle delegate's rollback gives back", async () => {
  const a = lead(); const { ref, expires } = await leadClaim(a, "Build the digamma widget");
  await a.delegates.apply(a.started("digamma", "Build the digamma widget"), NO_JOB);
  await kata(["claim", ref, "--ttl", "3h", "--json"]);
  const short = ref.split("#")[1];
  await a.core.tools.result(a.ctx, { toolName: "bash", input: { command: `kata claim ${short} --ttl 3h` }, isError: false, details: { exitCode: 0 } });
  await a.delegates.apply({ type: "exited", id: "digamma", outcome: "ended" }, NO_JOB);
  const view = (await show(ref)).issue;
  expect(Date.parse(view.assignment_expires_on) - expires).toBeGreaterThan(50 * 60_000);
});
