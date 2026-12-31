import { expect, test } from "bun:test";
import { createMcpRoute } from "../../core/mcp";
import { delegateContext } from "../../core/delegate-context";
import { owesWork } from "../../core/delegate-record";
import { delegateKeys } from "../../core/model";
import { delegatesFixture } from "./delegates-fixture";
import type { Delegates } from "../../core/delegates";
import { todoText } from "./delegates-findings-helpers";
import { hostTimers } from "../support/kata-fixture";

// Who closes the issue a delegate worked: the delegate its plan task, the lead a real ticket.
const { show, labels, lead, childRef, ticketRef, closeByDelegate, deleteIssue, requestsFor, resume, kata, fault, withSnapshot, LEAD } = delegatesFixture();
const SUBAGENT = delegateKeys("omp").subagent;
const leftLines = (text: string) => text.split("\n").filter(line => /left it open for you|which it did not finish/.test(line));
const closeOf = (ref: string) => `kata close ${ref} --done --message 'It is all done and verified by a test run' --test 'bun test'`;

async function on(work: "a ticket" | "a plan task", words = "") {
  const a = lead(), parent = await a.plan(["Build the lens widget", "Lead step"]);
  const ref = work === "a ticket" ? await ticketRef("Lens ticket") : await childRef(parent, "Build the lens widget");
  const text = `${work === "a ticket" ? `task: ${ref}` : 'Do "Build the lens widget"'}. ${words}`;
  await a.delegates.apply(a.started("lens", text));
  const child = a.delegate("lens");
  return { a, ref, child, exits: async (outcome: "completed" | "failed" | "aborted" = "completed") => {
    await a.delegates.apply({ type: "ranTool", id: "lens" });
    await a.delegates.apply({ type: "reported", id: "lens", text: "Changed the lens, commit abc1234, tests pass." });
    await a.delegates.apply({ type: "exited", id: "lens", outcome });
  } };
}

for (const [work, words, leaves] of [
  ["a ticket", "", true], ["a ticket", "Don't leave the Kata issue open.", false], ["a ticket", "Leave the Kata issue open.", true],
  ["a plan task", "", false], ["a plan task", "Leave the Kata issue open.", true],
] as const) test(`a delegate on ${work}${words && ` told "${words}"`} ${leaves ? "may not" : "may"} close it, in its shell or over MCP`, async () => {
  const { a, ref, child } = await on(work, words);
  expect((await show(ref)).issue.metadata[SUBAGENT]).toBe("lens");
  expect(a.delegates.agent("lens")?.leavesOpen).toBe(leaves);
  const mcp = createMcpRoute(a.core.delegates as never).route(a.ctx, "mcp__kata_close", { ref, reason: "done", message: "x".repeat(50), evidence: [] }, { delegate: "lens" });
  if (leaves) {
    const uid = (await show(ref)).issue.uid;
    expect(uid).toHaveLength(26);
    for (const command of [`git status && ${closeOf(ref)}`, closeOf(ref.split("#")[1]!), closeOf(uid), `mcp__kata_close ${ref} --reason done`, `mcp__kata_close -j '{"ref":"${ref}"}'`]) expect(await child.route(command).then(() => "ran", (error: Error) => error.message)).toContain("is the lead's to close");
    expect(mcp).toEqual({ refused: expect.stringContaining("is the lead's to close") });
  } else {
    expect(await child.route(closeOf(ref))).toContain("close");
    expect(mcp).not.toHaveProperty("refused");
  }
  // Naming the assigned issue in its own todo list is refused with what to do instead.
  const own = (await child.todo("done", { task: ref, message: "x".repeat(50), evidence: ["test:x"] })).text;
  expect(own).toContain("is your assigned issue");
  expect(own.includes("The lead closes it")).toBe(leaves);
  expect(own.includes(" close ")).toBe(!leaves);
  // Another issue, and a dry run, are no close of it.
  expect(await child.route(`kata close ${ref} --dry-run --done --message 'It is all done and verified by a test run' --test x`)).toContain("--dry-run");
  expect(await child.route(closeOf("zzz9"))).toContain("zzz9");
});

test("a delegate that leaves its issue open is told to report and not to close it, and any other how to close it", () => {
  const told = (leaveOpen: boolean) => delegateContext("kata", "Lens", "p#ab12", "lens-1", { parent: "p#ab12", workspace: "/w", sessionId: "s" }, { leaveOpen });
  expect(told(true)).toContain("Do not close it");
  expect(told(true)).not.toContain("--done");
  expect(told(false)).toContain("When verified, close it");
  expect(told(false)).toContain('if your task says "leave the Kata issue open"');
  for (const text of [told(true), told(false)]) expect(text).toContain("comment 'p#ab12' --body-stdin");
});

test("a later run's text sets and clears who closes a ticket, and one that says nothing keeps it", async () => {
  const { a, ref } = await on("a ticket");
  const leaves = () => a.delegates.agent("lens")?.leavesOpen;
  await a.delegates.apply(a.started("lens", "Don't leave the Kata issue open."));
  expect(leaves()).toBe(false);
  await a.delegates.apply(a.started("lens", "Go on."));
  expect(leaves()).toBe(false);
  await a.delegates.apply(a.started("lens", "Leave the Kata issue open."));
  expect(leaves()).toBe(true);
  expect((await show(ref)).issue.status).toBe("open");
});

test("a finished delegate leaves its ticket for the lead: labelled, in the lead's inbox, and told once with the close command, with no flag for a person", async () => {
  const { a, ref, exits } = await on("a ticket");
  await exits();
  const left = await show(ref);
  expect(left.issue.status).toBe("open");
  expect(labels(left)).toContain("needs-review");
  expect(left.issue.metadata["work.attention"]).not.toBe("needs-human");
  expect(left.issue.metadata.teammate).toBe(LEAD);
  expect(left.issue.metadata[SUBAGENT]).toBeUndefined();
  expect(left.comments.some((c: { body: string }) => c.body.includes("without closing"))).toBe(false);
  expect(await requestsFor(ref)).toBe(1);
  const lines = leftLines(await todoText(a, "Lead step"));
  expect(lines).toHaveLength(1);
  expect(lines[0]).toContain(`kata close ${ref} --done`);
  expect(leftLines(await todoText(a, "Build the lens widget"))).toEqual([]);
});

test("a ticket the lead closed from its inbox is no longer told as left open", async () => {
  const { a, ref, exits } = await on("a ticket");
  await exits();
  await closeByDelegate(ref, LEAD);
  expect(leftLines(await todoText(a, "Lead step"))).toEqual([]);
});

test("a hand back of a ticket cut off by an outage is finished by the next settle, and the lead is still told once", async () => {
  for (const cut of [(args: string[]) => args[0] === "notify", (args: string[]) => args[0] === "meta" && args[1] === "unset" && args[3] === SUBAGENT]) {
    const { a, ref, exits } = await on("a ticket");
    fault.failing = cut;
    await exits();
    fault.failing = undefined;
    const told = [(await a.view()).text, await todoText(a, "Lead step"), await todoText(a, "Build the lens widget")].flatMap(leftLines);
    expect((await show(ref)).issue.metadata[SUBAGENT]).toBeUndefined();
    expect(labels(await show(ref))).toContain("needs-review");
    expect(told).toHaveLength(1);
  }
});

test("on a host that says how a run ended, one that only says it ended hands its ticket back flagged", async () => {
  const { a, ref } = await on("a ticket");
  await a.delegates.apply({ type: "ranTool", id: "lens" });
  await a.delegates.apply({ type: "exited", id: "lens", outcome: "ended" });
  expect((await show(ref)).issue.metadata["work.attention"]).toBe("needs-human");
});

test("a delegate still on its ticket in a state an older plugin saved leaves it open too", async () => {
  const { a, ref } = await on("a ticket");
  await a.delegates.apply({ type: "ranTool", id: "lens" });
  const entries = withSnapshot(a.entries, record => { for (const key of ["leaveOpen", "mayClose", "jobs", "left"]) delete record[key]; });
  const b = await resume(a, { entries, live: ["lens"] });
  expect(b.delegates.agent("lens")?.leavesOpen).toBe(true);
  await b.delegates.apply({ type: "exited", id: "lens", outcome: "completed" });
  expect((await show(ref)).issue.status).toBe("open");
  expect(leftLines(await todoText(b, "Lead step"))).toHaveLength(1);
});

test("a ticket left open before the lead's session was resumed is still told", async () => {
  const { a, ref, exits } = await on("a ticket");
  await exits();
  const b = await resume(a);
  expect(leftLines(await todoText(b, "Lead step")).join()).toContain(ref);
});

test("a delegate that failed on its ticket hands it back flagged, and one whose ticket the lead closed first raises nothing", async () => {
  const failed = await on("a ticket");
  await failed.exits("failed");
  expect((await show(failed.ref)).issue.metadata["work.attention"]).toBe("needs-human");
  expect(leftLines(await todoText(failed.a, "Lead step"))).toEqual([]);

  const closed = await on("a ticket");
  await closeByDelegate(closed.ref, LEAD);
  await closed.exits();
  expect(labels(await show(closed.ref))).not.toContain("needs-review");
  expect(leftLines(await todoText(closed.a, "Lead step"))).toEqual([]);
});

const JOB = { jobId: "sub_1", machine: "win" };
type Work = { state: string; commit?: string; branch?: string; reason?: string };
async function job(work: "a ticket" | "a plan task", end: { status: string; work?: Work } | undefined, outcome: "completed" | "aborted" = "completed") {
  const run = await on(work);
  run.a.delegates.remoteStarted("lens", JOB);
  if (end) await run.a.delegates.remoteEnded("lens", JOB.jobId, end);
  await run.a.delegates.apply({ type: "reported", id: "lens", text: "Changed the lens on the other host." });
  await run.a.delegates.apply({ type: "exited", id: "lens", outcome });
  return { ...run, view: await show(run.ref), told: leftLines(await todoText(run.a, "Lead step")) };
}
const LANDED = { status: "done", work: { state: "landed", commit: "abc1234def", branch: "main" } };
const bodies = (view: { comments?: { body: string }[] }) => (view.comments ?? []).map(c => c.body).join("\n");

test("a remote job's landed work closes its plan task with the commit", async () => {
  const { view, told } = await job("a plan task", LANDED);
  expect(view.issue.status).toBe("closed");
  expect(JSON.stringify(view)).toContain("abc1234def");
  expect(bodies(view)).toContain("Changed the lens on the other host.");
  expect(view.issue.metadata[SUBAGENT]).toBeUndefined();
  expect(told).toEqual([]);
});

test("a remote job's landed work leaves a ticket open for the lead, with the commit and branch", async () => {
  const { view, told } = await job("a ticket", LANDED);
  expect(view.issue.status).toBe("open");
  expect(bodies(view)).toContain("landed as commit abc1234def on branch main");
  expect(told.join()).toContain("abc1234def");
});

for (const [work, says] of [
  [{ state: "applied" }, "not committed"], [{ state: "waiting", branch: "supervisor/sub_1", reason: "the check failed" }, "waits on branch supervisor/sub_1 (the check failed)"],
  [{ state: "unchanged" }, "changed no files"], [undefined, "reported no change"],
] as const) test(`a remote job whose work is ${work?.state ?? "not told"} leaves its plan task open and says where the work is`, async () => {
  const { view, told } = await job("a plan task", { status: "done", ...(work ? { work } : {}) });
  expect(view.issue.status).toBe("open");
  expect(view.issue.metadata["work.attention"]).not.toBe("needs-human");
  expect(told.join()).toContain(says);
});

test("a remote job whose agent never ran has its assignment rolled back", async () => {
  const { view, told } = await job("a plan task", { status: "error", work: { state: "unstarted" } });
  expect(view.issue.status).toBe("open");
  expect(view.issue.metadata[SUBAGENT]).toBeUndefined();
  expect(labels(view)).not.toContain("needs-review");
  expect(told).toEqual([]);
});

test("a remote job that did not end done, or whose end was never told, is handed back flagged though its work landed", async () => {
  for (const end of [{ ...LANDED, status: "error" }, undefined]) {
    const { view } = await job("a plan task", end);
    expect(view.issue.status).toBe("open");
    expect(view.issue.metadata["work.attention"]).toBe("needs-human");
  }
});

test("a cancel that came too late: the end told after the hand back notes the landed commit once and closes nothing", async () => {
  const { a, ref } = await job("a plan task", undefined, "aborted");
  for (let i = 0; i < 2; i++) await a.delegates.remoteEnded("lens", JOB.jobId, { ...LANDED, status: "canceled" });
  const view = await show(ref);
  expect(view.issue.status).toBe("open");
  expect(view.comments.filter((c: { body: string }) => c.body.includes("abc1234def"))).toHaveLength(1);
  expect(leftLines(await todoText(a, "Build the lens widget")).join()).toContain("abc1234def");
});

test("a message to the agent of an ended job starts a new job on the same issue, and an end of the earlier job no longer counts", async () => {
  const { a, ref } = await job("a plan task", { status: "done", work: { state: "unchanged" } });
  await a.delegates.apply(a.started("lens", "Now make the change."));
  a.delegates.remoteStarted("lens", { jobId: "sub_2", machine: "win" });
  await a.delegates.remoteEnded("lens", JOB.jobId, LANDED);
  await a.delegates.remoteEnded("lens", "sub_2", { status: "done", work: { state: "landed", commit: "feedbee1234", branch: "main" } });
  await a.delegates.apply({ type: "exited", id: "lens", outcome: "completed" });
  const view = await show(ref);
  expect(view.issue.status).toBe("closed");
  expect(JSON.stringify(view)).toContain("feedbee1234");
});

test("a follow-up sent while the ended job still settles does not take the place of that job's commit", async () => {
  const { a, ref } = await on("a plan task");
  a.delegates.remoteStarted("lens", JOB);
  await a.delegates.remoteEnded("lens", JOB.jobId, LANDED);
  const settling = a.delegates.apply({ type: "exited", id: "lens", outcome: "completed" });
  const going = a.delegates.apply(a.started("lens", "One more thing."));
  a.delegates.remoteStarted("lens", { jobId: "sub_2", machine: "win" });
  await a.delegates.remoteEnded("lens", "sub_2", { status: "done", work: { state: "unchanged" } });
  await Promise.all([settling, going]);
  expect(JSON.stringify(await show(ref))).toContain("abc1234def");
  await a.delegates.apply({ type: "exited", id: "lens", outcome: "completed" });
  expect(JSON.stringify(await show(ref))).toContain("abc1234def");
});

test("the commit of a job whose settle failed is still noted when a follow-up takes the run up", async () => {
  const { a, ref } = await on("a plan task");
  a.delegates.remoteStarted("lens", JOB);
  await a.delegates.remoteEnded("lens", JOB.jobId, LANDED);
  fault.failing = args => args[0] === "comment";
  await a.delegates.apply({ type: "exited", id: "lens", outcome: "completed" });
  fault.failing = undefined;
  const going = a.delegates.apply(a.started("lens", "One more thing."));
  a.delegates.remoteStarted("lens", { jobId: "sub_2", machine: "win" });
  await going;
  await a.view();
  expect(bodies(await show(ref))).toContain("abc1234def");
});

test("a late end told while Kata is down is noted by a later settle", async () => {
  const { a, ref } = await job("a plan task", undefined, "aborted");
  fault.failing = args => args[0] === "comment";
  await a.delegates.remoteEnded("lens", JOB.jobId, { ...LANDED, status: "canceled" });
  expect(bodies(await show(ref))).not.toContain("abc1234def");
  fault.failing = undefined;
  const { text } = await a.view();
  expect(bodies(await show(ref))).toContain("abc1234def");
  expect(leftLines(text).join()).toContain("abc1234def");
});

test("a close Kata throttles is tried again, not handed to the lead", async () => {
  const run = await on("a plan task");
  run.a.delegates.remoteStarted("lens", JOB);
  await run.a.delegates.remoteEnded("lens", JOB.jobId, LANDED);
  fault.throttled = args => args[0] === "close";
  fault.skew = 0;
  await run.a.delegates.apply({ type: "exited", id: "lens", outcome: "completed" });
  expect((await show(run.ref)).issue.metadata[SUBAGENT]).toBe("lens");
  fault.throttled = undefined;
  fault.skew = 10 * 60_000;
  await run.a.view();
  expect((await show(run.ref)).issue.status).toBe("closed");
  expect(leftLines(await todoText(run.a, "Lead step"))).toEqual([]);
});

test("a landed plan task somebody took over, or that names an unmerged PR, is not closed", async () => {
  for (const change of [["meta", "set", "work.pr_url", "https://github.com/o/r/pull/1"], ["meta", "set", SUBAGENT, "somebody-else"]]) {
    const run = await on("a plan task");
    run.a.delegates.remoteStarted("lens", JOB);
    await run.a.delegates.remoteEnded("lens", JOB.jobId, LANDED);
    // Between the settle's first read and its close: with the comment that names the commit.
    let changed = false;
    fault.holding = async args => { if (args[0] === "comment" && !changed) { changed = true; await kata([change[0]!, change[1]!, run.ref, change[2]!, change[3]!, "--json"]); } };
    await run.a.delegates.apply({ type: "exited", id: "lens", outcome: "completed" });
    fault.holding = undefined;
    expect(changed).toBe(true);
    expect((await show(run.ref)).issue.status).toBe("open");
  }
});

test("the end of a job a resumed session took up under a new agent reaches the agent that holds the issue", async () => {
  const { a, ref } = await on("a plan task");
  a.delegates.remoteStarted("lens", JOB);
  await a.delegates.apply(a.started("lens-2", 'Do "Build the lens widget"'));
  a.delegates.remoteStarted("lens-2", JOB);
  await a.delegates.remoteEnded("lens-2", JOB.jobId, LANDED);
  await a.delegates.apply({ type: "exited", id: "lens-2", outcome: "completed" });
  await a.delegates.apply({ type: "exited", id: "lens", outcome: "aborted" });
  expect((await show(ref)).issue.status).toBe("closed");
});

test("a job said to be lost after its work landed still closes its task with the commit", async () => {
  const { a, ref } = await on("a plan task");
  a.delegates.remoteStarted("lens", JOB);
  await a.delegates.remoteEnded("lens", JOB.jobId, LANDED);
  await a.delegates.remoteEnded("lens", JOB.jobId, { status: "lost" });
  await a.delegates.apply({ type: "exited", id: "lens", outcome: "completed" });
  expect((await show(ref)).issue.status).toBe("closed");
});

test("a job taken up again after its first agent was handed back closes the task for the agent that has it now", async () => {
  const { a, ref } = await job("a plan task", undefined, "aborted");
  await a.delegates.apply(a.started("lens-2", 'Do "Build the lens widget"'));
  a.delegates.remoteStarted("lens-2", JOB);
  await a.delegates.remoteEnded("lens-2", JOB.jobId, LANDED);
  await a.delegates.apply({ type: "exited", id: "lens-2", outcome: "completed" });
  expect((await show(ref)).issue.status).toBe("closed");
  expect(leftLines(await todoText(a, "Lead step"))).toEqual([]);
});

test("each of three quick jobs of one agent has its commit on the issue", async () => {
  const { a, ref } = await on("a plan task");
  const work = (n: number) => ({ status: "done", work: { state: "landed", commit: `c0ffee${n}${n}${n}${n}`, branch: "main" } });
  const all: Promise<unknown>[] = [];
  for (const n of [1, 2, 3]) {
    if (n > 1) all.push(a.delegates.apply(a.started("lens", "Again.")));
    a.delegates.remoteStarted("lens", { jobId: `sub_${n}`, machine: "win" });
    all.push(a.delegates.remoteEnded("lens", `sub_${n}`, work(n)), a.delegates.apply({ type: "exited", id: "lens", outcome: "completed" }));
  }
  await Promise.all(all);
  await a.view();
  const issue = JSON.stringify(await show(ref));
  expect((await show(ref)).issue.status).toBe("closed");
  expect(issue).toContain("c0ffee1111");
});

test("a run that goes on after a cut-off hand back is not told as finished, and its own end is", async () => {
  const { a, ref } = await on("a ticket");
  a.delegates.remoteStarted("lens", JOB);
  await a.delegates.remoteEnded("lens", JOB.jobId, LANDED);
  fault.failing = args => args[0] === "notify";
  await a.delegates.apply({ type: "exited", id: "lens", outcome: "completed" });
  fault.failing = undefined;
  await a.delegates.apply(a.started("lens", "One more fix."));
  a.delegates.remoteStarted("lens", { jobId: "sub_2", machine: "win" });
  expect(leftLines(await todoText(a, "Lead step"))).toEqual([]);
  await a.delegates.remoteEnded("lens", "sub_2", { status: "done", work: { state: "landed", commit: "feedbee1234", branch: "main" } });
  await a.delegates.apply({ type: "exited", id: "lens", outcome: "completed" });
  const told = leftLines(await todoText(a, "Build the lens widget"));
  expect(told).toHaveLength(1);
  expect(told[0]).toContain("feedbee1234");
  expect((await show(ref)).issue.status).toBe("open");
});

test("a late end on an issue another agent works by now is noted, and the lead is not told to close it", async () => {
  const { a, ref } = await job("a plan task", undefined, "aborted");
  await a.delegates.apply(a.started("next", 'Do "Build the lens widget"'));
  await a.delegates.remoteEnded("lens", JOB.jobId, { ...LANDED, status: "canceled" });
  expect(bodies(await show(ref))).toContain("abc1234def");
  expect(leftLines(await todoText(a, "Lead step"))).toEqual([]);
});

test("a late end on an issue that is gone is dropped, not tried for ever", async () => {
  const { a, ref } = await job("a plan task", undefined, "aborted");
  await deleteIssue(ref);
  await a.delegates.remoteEnded("lens", JOB.jobId, { ...LANDED, status: "canceled" });
  expect(a.delegates.pending()).toEqual([]);
  expect(owesWork(a.store.get("lens")!)).toBe(false);
});

for (const [turn, flagged] of [["had finished its turn", false], ["was cut off in a turn", true]] as const) test(`a teammate that ${turn} when its lead's session ends hands its ticket back ${flagged ? "flagged" : "without the flag"}`, async () => {
  const a = lead(); await a.plan(["Lead step"]);
  const ref = await ticketRef("Mate ticket");
  await a.delegates.apply(a.started("mate", `task: ${ref}`, { isTeammate: true }));
  await a.delegates.apply({ type: "ranTool", id: "mate" });
  await a.delegates.apply({ type: "exited", id: "mate", outcome: "completed" });
  if (flagged) { await a.delegates.woken("mate"); await a.delegates.apply({ type: "ranTool", id: "mate" }); }
  await a.core.session.shutdown(a.ctx);
  const left = await show(ref);
  expect(labels(left)).toContain("needs-review");
  expect(left.issue.metadata["work.attention"] === "needs-human").toBe(flagged);
});

test("the same job's end told again under another agent raises nothing a second time", async () => {
  const { a, ref } = await job("a ticket", LANDED);
  const before = (await show(ref)).comments.length;
  await kata(["label", "rm", ref, "needs-review", "--json"]);
  await a.delegates.apply(a.started("lens-2", `task: ${ref}`));
  a.delegates.remoteStarted("lens-2", JOB);
  await a.delegates.remoteEnded("lens-2", JOB.jobId, LANDED);
  await a.delegates.apply({ type: "exited", id: "lens-2", outcome: "completed" });
  const view = await show(ref);
  expect(labels(view)).not.toContain("needs-review");
  expect(view.comments).toHaveLength(before);
  expect(leftLines(await todoText(a, "Build the lens widget"))).toEqual([]);
});

test("a landed plan task Kata refuses to close for an open child is left for the lead with the reason", async () => {
  const run = await on("a plan task");
  await kata(["create", "Loose end", "--parent", run.ref, "--json"]);
  run.a.delegates.remoteStarted("lens", JOB);
  await run.a.delegates.remoteEnded("lens", JOB.jobId, LANDED);
  await run.a.delegates.apply({ type: "exited", id: "lens", outcome: "completed" });
  expect((await show(run.ref)).issue.status).toBe("open");
  expect(leftLines(await todoText(run.a, "Lead step")).join()).toContain("could not close");
});

for (const first of [undefined, "lost"]) test(`a job taken up again under the same agent id closes its task by the end it lands with${first ? `, though it was told as ${first} first` : ""}`, async () => {
  const { a, ref } = await on("a plan task");
  a.delegates.remoteStarted("lens", JOB);
  const b = await resume(a);
  // The lost run is handed back first, as it is before the other host says anything.
  await b.view();
  await b.delegates.apply(b.started("lens", 'Do "Build the lens widget"'));
  b.delegates.remoteStarted("lens", JOB);
  if (first) await b.delegates.remoteEnded("lens", JOB.jobId, { status: first });
  await b.delegates.remoteEnded("lens", JOB.jobId, LANDED);
  await b.delegates.apply({ type: "exited", id: "lens", outcome: "completed" });
  expect((await show(ref)).issue.status).toBe("closed");
});

const commit = (sha: string) => ({ status: "done", work: { state: "landed", commit: sha, branch: "main" } });
async function followUp(a: ReturnType<typeof lead>, jobId: string, end: { status: string; work?: Work }, outcome: "completed" | "failed" = "completed") {
  await a.delegates.apply(a.started("lens", "One more fix."));
  a.delegates.remoteStarted("lens", { jobId, machine: "win" });
  await a.delegates.remoteEnded("lens", jobId, end);
  await a.delegates.apply({ type: "exited", id: "lens", outcome });
}

test("a late end of an earlier job does not take the place of a newer job's untold line: one line names both", async () => {
  const { a } = await on("a ticket");
  a.delegates.remoteStarted("lens", JOB);
  await a.delegates.apply({ type: "exited", id: "lens", outcome: "aborted" });
  await followUp(a, "sub_2", commit("feedbee1234"));
  await a.delegates.remoteEnded("lens", JOB.jobId, { ...LANDED, status: "canceled" });
  const told = leftLines(await todoText(a, "Lead step"));
  expect(told).toHaveLength(1);
  expect(told[0]).toMatch(/abc1234def.*feedbee1234/);
});

test("a finished job's commit stays in the lead's line when a follow-up changes nothing", async () => {
  const { a } = await on("a ticket");
  a.delegates.remoteStarted("lens", JOB);
  await a.delegates.remoteEnded("lens", JOB.jobId, LANDED);
  await a.delegates.apply({ type: "exited", id: "lens", outcome: "completed" });
  await followUp(a, "sub_2", { status: "done", work: { state: "unchanged" } });
  const told = leftLines(await todoText(a, "Lead step"));
  expect(told).toHaveLength(1);
  expect(told[0]).toMatch(/abc1234def.*changed no files/);
  expect(leftLines(await todoText(a, "Build the lens widget"))).toEqual([]);
});

test("a subagent that goes on without a new start takes back the line of its cut-off hand back", async () => {
  const { a, exits } = await on("a ticket");
  fault.failing = args => args[0] === "notify";
  await exits();
  fault.failing = undefined;
  await a.delegates.woken("lens");
  expect(leftLines(await todoText(a, "Lead step"))).toEqual([]);
  await a.delegates.apply({ type: "exited", id: "lens", outcome: "failed" });
  expect(leftLines(await todoText(a, "Build the lens widget"))).toEqual([]);
});

for (const [who, change] of [["claimed by another actor", (ref: string) => ["assign", ref, "somebody-else"]], ["taken by another teammate", (ref: string) => ["meta", "set", ref, "teammate", "other-mate"]]] as const) test(`a late end on an issue ${who} is noted, and the lead is not told to close it`, async () => {
  const { a, ref } = await job("a plan task", undefined, "aborted");
  await kata([...change(ref), "--json"]);
  await a.delegates.remoteEnded("lens", JOB.jobId, { ...LANDED, status: "canceled" });
  expect(bodies(await show(ref))).toContain("abc1234def");
  expect(leftLines(await todoText(a, "Lead step"))).toEqual([]);
});

test("one late end of a job two finished agents stood for is one line for the lead", async () => {
  const { a } = await job("a plan task", undefined, "aborted");
  await a.delegates.apply(a.started("lens-2", 'Do "Build the lens widget"'));
  a.delegates.remoteStarted("lens-2", JOB);
  await a.delegates.apply({ type: "exited", id: "lens-2", outcome: "aborted" });
  await a.delegates.remoteEnded("lens-2", JOB.jobId, { ...LANDED, status: "canceled" });
  expect(leftLines(await todoText(a, "Lead step"))).toHaveLength(1);
});

test("a late end Kata refuses for good is dropped, and one it throttles arms a retry", async () => {
  const refused = await job("a plan task", undefined, "aborted");
  fault.refuse = args => args[0] === "show" ? { code: 3, stdout: "", stderr: '{"error":{"kind":"validation","code":"validation","message":"refused for good","exit_code":3}}\n' } : undefined;
  await refused.a.delegates.remoteEnded("lens", JOB.jobId, { ...LANDED, status: "canceled" });
  fault.refuse = undefined;
  expect(owesWork(refused.a.store.get("lens")!)).toBe(false);

  const run = await job("a plan task", undefined, "aborted");
  const timers = hostTimers(run.a.ctx);
  fault.throttled = args => args[0] === "comment";
  await run.a.delegates.remoteEnded("lens", JOB.jobId, { ...LANDED, status: "canceled" });
  expect(timers.size).toBeGreaterThan(0);
});

test("a subagent waiting on its background work when its lead's session ends hands its ticket back flagged", async () => {
  const a = lead(); await a.plan(["Lead step"]);
  const ref = await ticketRef("Waiting ticket");
  await a.delegates.apply(a.started("lens", `task: ${ref}`));
  await a.delegates.apply({ type: "ranTool", id: "lens" });
  await a.delegates.apply({ type: "exited", id: "lens", outcome: "completed", waiting: true });
  await a.core.session.shutdown(a.ctx);
  expect((await show(ref)).issue.metadata["work.attention"]).toBe("needs-human");
});

test("a teammate cut off in a later turn does not count as finished for having finished an earlier one", async () => {
  const a = lead(); await a.plan(["Lead step"]);
  const ref = await ticketRef("Mate ticket again");
  await a.delegates.apply(a.started("mate", `task: ${ref}`, { isTeammate: true }));
  await a.delegates.apply({ type: "ranTool", id: "mate" });
  await a.delegates.apply({ type: "exited", id: "mate", outcome: "completed" });
  // The session's end cannot hand the ticket back, and the teammate's next turn is cut off by the next end.
  fault.failing = args => args[0] === "show";
  await a.core.session.shutdown(a.ctx);
  fault.failing = undefined;
  await a.delegates.woken("mate");
  await a.delegates.apply({ type: "ranTool", id: "mate" });
  await a.core.session.shutdown(a.ctx);
  expect((await show(ref)).issue.metadata["work.attention"]).toBe("needs-human");
});

test("a commit noted while a later run goes on is in the line that run's end tells", async () => {
  const { a } = await on("a ticket");
  a.delegates.remoteStarted("lens", JOB);
  await a.delegates.remoteEnded("lens", JOB.jobId, LANDED);
  // The first run's settle fails before it owes the lead anything.
  fault.failing = args => args[0] === "comment";
  await a.delegates.apply({ type: "exited", id: "lens", outcome: "completed" });
  fault.failing = undefined;
  await a.delegates.apply(a.started("lens", "One more fix."));
  a.delegates.remoteStarted("lens", { jobId: "sub_2", machine: "win" });
  await a.view();
  await a.delegates.remoteEnded("lens", "sub_2", commit("feedbee1234"));
  await a.delegates.apply({ type: "exited", id: "lens", outcome: "completed" });
  const told = leftLines(await todoText(a, "Lead step"));
  expect(told).toHaveLength(1);
  expect(told[0]).toMatch(/abc1234def.*feedbee1234/);
});

test("a follow-up that used no tool keeps the untold line of the run before", async () => {
  const { a, ref, exits } = await on("a ticket");
  await exits();
  await a.delegates.apply(a.started("lens", "Anything else?"));
  await a.delegates.apply({ type: "exited", id: "lens", outcome: "completed" });
  expect(leftLines(await todoText(a, "Lead step")).join()).toContain(ref);
});

test("a line is not told while its agent's follow-up is queued or going", async () => {
  const { a, exits } = await on("a ticket");
  await exits();
  const going = a.delegates.apply(a.started("lens", "One more fix."));
  expect((a.core.delegates as unknown as Delegates).owed([]).filter(notice => notice.kind === "left-open")).toEqual([]);
  await going;
  expect(leftLines(await todoText(a, "Lead step"))).toEqual([]);
});

test("a line is not told while another subagent works the issue", async () => {
  const { a, ref, exits } = await on("a ticket");
  await exits();
  await a.delegates.apply(a.started("next", `task: ${ref}`));
  expect((await show(ref)).issue.metadata[SUBAGENT]).toBe("next");
  expect(leftLines(await todoText(a, "Lead step"))).toEqual([]);
  await a.delegates.apply({ type: "exited", id: "next", outcome: "completed" });
  expect(leftLines(await todoText(a, "Build the lens widget")).join()).toContain(ref);
});

test("after a later run failed, the line says where the earlier work is and claims no finish", async () => {
  const { a } = await on("a ticket");
  a.delegates.remoteStarted("lens", JOB);
  await a.delegates.remoteEnded("lens", JOB.jobId, LANDED);
  await a.delegates.apply({ type: "exited", id: "lens", outcome: "completed" });
  await followUp(a, "sub_2", { status: "error" }, "failed");
  const told = leftLines(await todoText(a, "Lead step"));
  expect(told).toHaveLength(1);
  expect(told[0]).toContain("abc1234def");
  expect(told[0]).not.toContain("left it open for you");
});
