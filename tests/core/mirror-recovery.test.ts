import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import path from "node:path";
import { settingByName, varsOf } from "../../core/settings";
import { realKata, unique } from "../support/kata-fixture";
import { daemonUnavailable, internalFailure } from "../support/kata-errors";
import type { InterruptedUpdate, NativePhase } from "../../core/native-mirror";
import { diffTodoList } from "../../core/list-diff";
import { planOf } from "../../core/list-apply";
import { ompCore } from "../support/core-host";
import { WORDING as HERMES_WORDING } from "../../plugins/hermes/src/host-wording";

const PROJECT = "delegates-test";
const { binary, cwd, run, kata, text } = realKata({ prefix: "mirrec", author: "v2-builder", project: PROJECT, adopt: true });

type Exec = Parameters<typeof ompCore>[0]["exec"];
function session(wrap: (real: Exec) => Exec = real => real, wholeList?: true, wording?: typeof HERMES_WORDING, variables?: Record<string, string>) {
  const id = `mirrec-${unique()}`, entries: any[] = [];
  const real: Exec = async (_file, args, opts) => run(args, opts.cwd, opts.timeout, undefined, opts.input);
  const core = ompCore({ entries, executable: binary, exec: wrap(real), wholeList, wording, variables });
  return { core, ctx: { cwd, sessionManager: { getSessionId: () => id, getBranch: () => entries } } };
}
const list = (statuses: Record<string, NativePhase["tasks"][number]["status"]>): NativePhase[] => [{ name: "Tasks", tasks: Object.entries(statuses).map(([content, status]) => ({ content, status })) }];
const title = (name: string) => `${name} ${unique()}`;
const allIssues = async (): Promise<any[]> => (await kata(["list", "--all", "--status", "all", "--json"])).issues;
const issueOf = async (name: string) => (await allIssues()).find(issue => issue.title === name);
const refsOf = async (...names: string[]) => { const issues = await allIssues(); return names.map(name => `${PROJECT}#${issues.find(issue => issue.title === name).short_id}`); };

test("a failed read of the project list makes no parent for a step that can only be a ticket", async () => {
  const { core, ctx } = session(real => async (file, args, opts) => args[0] === "projects" && args[1] === "list" ? internalFailure("boom") : real(file, args, opts));
  const count = async () => (await kata(["list", "--all", "--status", "all", "--json"])).issues.length;
  const before = await count();
  await core.todo.mirror(ctx, list({ "Claim App#ab12: fix it": "pending" }));
  expect(await count()).toBe(before);
});

test("a step the list moves from completed back to pending reopens its closed issue, with a record of the update kept", async () => {
  const { core, ctx } = session();
  const a = title("Parse");
  await core.todo.mirror(ctx, list({ [a]: "pending" }));
  const task = await issueOf(a);
  await text(["claim", `${PROJECT}#${task.short_id}`]);
  await text(["close", `${PROJECT}#${task.short_id}`, "--done", "--message", "Closed by the test to show a list may still reopen what it finished.", "--test", "true"]);
  for (const status of ["completed", "pending"] as const) {
    core.todo.recovery.begin(list({ [a]: status }));
    await core.todo.mirror(ctx, list({ [a]: status }));
  }
  expect((await issueOf(a)).status).toBe("open");
});

const statusesOf = async (name: string) => (await allIssues()).filter(issue => issue.title === name).map(issue => issue.status).sort();

test("a new plan that repeats a finished step gets a new issue and leaves the finished one closed", async () => {
  const { core, ctx } = session();
  const [a, other] = [title("Run the tests"), title("Docs")];
  await core.todo.mirror(ctx, list({ [a]: "pending", [other]: "pending" }));
  await closeTask(a);
  await core.todo.mirror(ctx, list({ [a]: "completed", [other]: "pending" }));
  const next: NativePhase[] = [{ name: "Release", tasks: [{ content: a, status: "in_progress" }, { content: other, status: "pending" }] }];
  expect(await core.todo.listRefusal(ctx, list({ [a]: "completed", [other]: "pending" }), next, { op: "init" })).toBeUndefined();
  await core.todo.mirror(ctx, next);
  const made = (await allIssues()).filter(issue => issue.title === a);
  expect(made.map(issue => issue.status).sort()).toEqual(["closed", "open"]);
  expect(made.find(issue => issue.status === "open").metadata["todo.phase"]).toBe("Release");
});

test("a refused step of a new plan is still new when the same list comes again, also after a restart", async () => {
  const id = `mirrec-${unique()}`, entries: any[] = [];
  let refusing: string | undefined;
  const exec: Exec = async (_file, args, opts) => refusing && args[0] === "create" && args.includes(refusing) ? internalFailure("boom") : run(args, opts.cwd, opts.timeout, undefined, opts.input);
  const started = () => ({ core: ompCore({ entries, executable: binary, exec }), ctx: { cwd, sessionManager: { getSessionId: () => id, getBranch: () => entries } } });
  const [a, other] = [title("Run the tests"), title("Docs")];
  const first = started();
  await first.core.todo.mirror(first.ctx, list({ [a]: "pending" }));
  await closeTask(a);
  await first.core.todo.mirror(first.ctx, list({ [a]: "completed" }));
  refusing = a;
  const next = list({ [a]: "pending", [other]: "pending" });
  expect(await first.core.todo.listRefusal(first.ctx, list({ [a]: "completed" }), next, { op: "init" })).toBeUndefined();
  await first.core.todo.mirror(first.ctx, next);
  expect(await statusesOf(a)).toEqual(["closed"]);
  refusing = undefined;
  const second = started();
  await second.core.todo.mirror(second.ctx, next);
  expect(await statusesOf(a)).toEqual(["closed", "open"]);
});

test("`todo init` repeating a step closed in Kata while omp still listed it open makes a new issue", async () => {
  const { core, ctx } = session();
  const a = title("Run the tests");
  const running = list({ [a]: "pending" });
  await core.todo.mirror(ctx, running);
  await closeTask(a);
  expect(await core.todo.listRefusal(ctx, running, running, { op: "init" })).toBeUndefined();
  await core.todo.mirror(ctx, running);
  expect(await statusesOf(a)).toEqual(["closed", "open"]);
});

const phased = (name: string, statuses: Record<string, NativePhase["tasks"][number]["status"]>): NativePhase[] => [{ ...list(statuses)[0]!, name }];
const runs = (issues: any[], name: string) => issues.filter(issue => issue.title === name).map(issue => [issue.status, issue.metadata["todo.phase"]]).sort();
const EARLIER = "Closed by the test as a step of the earlier plan, before the next one is sent.";

test("a new plan that lists a finished or dropped step under another phase leaves the earlier issue where it was", async () => {
  const { core, ctx } = session(undefined, true);
  const [done, dropped] = [title("Run the tests"), title("Draft")];
  await core.todo.mirror(ctx, phased("Build", { [done]: "pending", [dropped]: "pending" }));
  const [doneRef, droppedRef] = await refsOf(done, dropped);
  await text(["close", doneRef!, "--done", "--message", EARLIER, "--test", "true"]);
  await text(["close", droppedRef!, "--wontfix", "--message", EARLIER]);
  await core.todo.mirror(ctx, phased("Build", { [done]: "completed", [dropped]: "abandoned" }));
  await core.todo.mirror(ctx, phased("Polish", { [done]: "pending", [dropped]: "pending" }));
  // A later pass sees the new issues and must not move the old ones either.
  await core.todo.mirror(ctx, phased("Polish", { [done]: "in_progress", [dropped]: "pending" }));
  const issues = await allIssues();
  for (const step of [done, dropped]) expect(runs(issues, step)).toEqual([["closed", "Build"], ["open", "Polish"]]);
});

test("a renamed phase writes nothing on a closed task another actor owns", async () => {
  const { core, ctx } = session();
  const [theirs, mine] = [title("Theirs"), title("Mine")];
  await core.todo.mirror(ctx, phased("Build", { [theirs]: "pending", [mine]: "pending" }));
  const ref = `${PROJECT}#${(await issueOf(theirs)).short_id}`;
  await text(["claim", ref, "--as", "bob", "--force"]);
  await text(["close", ref, "--as", "bob", "--done", "--message", EARLIER, "--test", "true"]);
  await core.todo.mirror(ctx, phased("Build", { [theirs]: "completed", [mine]: "pending" }));
  await core.todo.mirror(ctx, phased("Implementation", { [theirs]: "completed", [mine]: "pending" }));
  const issues = await allIssues();
  expect(runs(issues, theirs)).toEqual([["closed", "Build"]]);
  expect(runs(issues, mine)).toEqual([["open", "Implementation"]]);
});

test("a finished task nobody claimed, moved back to pending, is reopened with its status set", async () => {
  const { core, ctx } = session();
  const [a, other] = [title("Parse"), title("Docs")];
  await core.todo.mirror(ctx, list({ [a]: "pending", [other]: "pending" }));
  const task = await issueOf(a);
  await text(["close", `${PROJECT}#${task.short_id}`, "--done", "--message", "Closed by the test without a claim, as a person or a script closes a task.", "--test", "true"]);
  await core.todo.mirror(ctx, list({ [a]: "completed", [other]: "pending" }));
  await core.todo.mirror(ctx, list({ [a]: "pending", [other]: "pending" }));
  const after = await issueOf(a);
  expect(after.status).toBe("open");
  expect(after.metadata["todo.status"]).toBe("pending");
});

test("a ticket item ticked before its ticket closed is open again, marked reopened, once somebody reopens the ticket", async () => {
  const { core, ctx } = session();
  const made = await kata(["create", title("Ticket ticked first"), "--json"]);
  const ref = `${PROJECT}#${made.issue.short_id}`, item = `${ref}: ship it`;
  const row = async () => (await core.todo.apply(ctx, "view", {}, { force: true })).view!.phases.flatMap(phase => phase.tasks).find(t => t.content === item)!;
  await core.todo.mirror(ctx, list({ [item]: "pending" }));
  await core.todo.mirror(ctx, list({ [item]: "completed" }));
  expect((await row()).status).toBe("completed");
  await text(["close", ref, "--done", "--message", "Closed by the test after the item was ticked, as a merge or a person would.", "--test", "true"]);
  expect((await row()).status).toBe("completed");
  await kata(["reopen", ref, "--json"]);
  await core.todo.mirror(ctx, list({ [item]: "completed" }));
  expect((await core.todo.result(ctx, list({ [item]: "completed" }))).notice).toContain(`(${ref}) was reopened`);
  expect(await row()).toMatchObject({ status: "pending", reopened: "completed" });
});

test("a ticket item blocked on PRs that the list then completes keeps none of them", async () => {
  const { core, ctx } = session();
  const made = await kata(["create", title("Ticket completed while parked"), "--json"]);
  const ref = `${PROJECT}#${made.issue.short_id}`, item = `${ref}: ship it`;
  const urls = ["https://github.com/o/r/pull/1", "https://github.com/o/r/pull/2"];
  const row = async () => planOf(await core.todo.apply(ctx, "view", {}, { force: true }))[0];
  const saved = () => [...ctx.sessionManager.getBranch()].reverse().find(entry => entry.data?.named).data.named[0];
  await core.todo.mirror(ctx, list({ [item]: "pending" }));
  expect((await core.todo.apply(ctx, "block", { task: item, reason: "review", evidence: urls.map(url => `pr:${url}`) })).failed).toBeFalsy();
  await text(["meta", "set", ref, "work.pr_state", "closed"]);
  await row();
  expect(saved()).toMatchObject({ status: "blocked", pr: urls[0], prs: urls, prState: "closed" });
  await core.todo.mirror(ctx, list({ [item]: "completed" }));
  expect(await row()).toMatchObject({ status: "completed", pr: undefined, prs: undefined });
  expect(saved().prState).toBeUndefined();
});

test("an issue reopened under a list that still shows its item done or dropped is told once, and again when reopened again", async () => {
  const { core, ctx } = session();
  const [done, dropped, theirs] = [title("Parse"), title("Docs"), title("Ship")];
  await core.todo.mirror(ctx, list({ [done]: "pending", [dropped]: "pending", [theirs]: "pending" }));
  const [doneRef, droppedRef, theirsRef] = await refsOf(done, dropped, theirs) as [string, string, string];
  await closeRef(doneRef);
  await closeRef(theirsRef);
  const sent = list({ [done]: "completed", [dropped]: "abandoned", [theirs]: "completed" });
  // The next read of the plan tells it, as a prompt's does.
  const notice = async () => { await core.todo.mirror(ctx, sent); return (await core.todo.result(ctx, sent)).notice ?? ""; };
  expect(await notice()).not.toContain("was reopened");
  for (const ref of [doneRef, droppedRef, theirsRef]) await kata(["reopen", ref, "--json"]);
  await kata(["claim", theirsRef, "--as", "someone-else", "--force", "--json"]);
  const first = await notice();
  expect(first).toContain(`(${doneRef}) was reopened`);
  expect(first).toContain(`(${droppedRef}) was reopened`);
  expect(first).not.toContain(`(${theirsRef}) was reopened`);
  expect(await notice()).not.toContain("was reopened");
  await closeRef(doneRef);
  await notice();
  await kata(["reopen", doneRef, "--json"]);
  expect(await notice()).toContain(`(${doneRef}) was reopened`);
});

// A mirrored list whose one item is done in the list and closed in Kata, beside an open one that keeps the plan going.
const finished = async (wrap?: (real: Exec) => Exec) => {
  const { core, ctx } = session(wrap);
  const [a, other] = [title("Parse"), title("Docs")];
  await core.todo.mirror(ctx, list({ [a]: "pending", [other]: "pending" }));
  const [ref] = await refsOf(a) as [string];
  await closeRef(ref);
  const sent = list({ [a]: "completed", [other]: "pending" });
  await core.todo.mirror(ctx, sent);
  const notice = async (now = sent) => (await core.todo.result(ctx, now)).notice ?? "";
  return { core, ctx, a, other, ref, sent, notice };
};

test("an item the same pass starts gets no reopened line", async () => {
  const { core, ctx, a, other, ref, notice } = await finished();
  await kata(["reopen", ref, "--json"]);
  const started = list({ [a]: "in_progress", [other]: "pending" });
  await core.todo.mirror(ctx, started);
  expect(await notice(started)).not.toContain("was reopened");
});

test("an outage at the step that starts a reopened item leaves no reopened line, as the list already corrected it", async () => {
  let down = false;
  const { core, ctx, a, other, ref, notice } = await finished(real => async (file, args, opts) => down && (args[0] === "claim" || args[0] === "meta") ? daemonUnavailable() : real(file, args, opts));
  await kata(["reopen", ref, "--json"]);
  down = true;
  const started = list({ [a]: "in_progress", [other]: "pending" });
  await core.todo.mirror(ctx, started);
  expect(await notice(started)).not.toContain("was reopened");
});

test("a pass that throws leaves no reopened line for a list that no longer shows the item done", async () => {
  let down = false;
  const { core, ctx, a, other, ref, sent, notice } = await finished(real => async (file, args, opts) => down && args[0] === "edit" ? daemonUnavailable() : real(file, args, opts));
  await kata(["reopen", ref, "--json"]);
  // Read while the list still shows it done, with no result in between to take a line.
  await core.todo.mirror(ctx, sent);
  down = true;
  const renamed = title("Guides"), started = list({ [a]: "in_progress", [renamed]: "pending" });
  await core.todo.mirror(ctx, started, { renames: [{ from: other, to: renamed }] });
  expect(await notice(started)).not.toContain("was reopened");
});

test("an issue reopened and closed again before the lead's next result gets no reopened line", async () => {
  const { core, ctx, ref, sent, notice } = await finished();
  await kata(["reopen", ref, "--json"]);
  await core.todo.mirror(ctx, sent);
  await closeRef(ref);
  await core.todo.mirror(ctx, sent);
  expect(await notice()).not.toContain("was reopened");
});

test("a dropped item reopened under a Hermes list is told a way to drop it again that the list check accepts", async () => {
  const { core, ctx } = session(real => real, true, HERMES_WORDING);
  const [a, other] = [title("Parse"), title("Docs")];
  await core.todo.mirror(ctx, list({ [a]: "pending", [other]: "pending" }));
  const sent = list({ [a]: "abandoned", [other]: "pending" });
  await core.todo.mirror(ctx, sent);
  const ref = `${PROJECT}#${(await issueOf(a)).short_id}`;
  await kata(["reopen", ref, "--json"]);
  await core.todo.mirror(ctx, sent);
  expect((await core.todo.result(ctx, sent)).notice).toContain("pending, then cancelled");
  expect(await core.todo.listRefusal(ctx, sent, list({ [other]: "pending" }))).toContain(ref);
  const again = list({ [a]: "pending", [other]: "pending" });
  expect(await core.todo.listRefusal(ctx, sent, again)).toBeUndefined();
  await core.todo.mirror(ctx, again);
  expect(await core.todo.listRefusal(ctx, again, sent)).toBeUndefined();
  await core.todo.mirror(ctx, sent);
  expect((await issueOf(a)).status).toBe("closed");
});

test("a result that did not wait for its list's pass judges a reopened item by its own list", async () => {
	const { core, ctx, a, other, ref, sent, notice } = await finished();
	await kata(["reopen", ref, "--json"]);
	await core.todo.mirror(ctx, sent);
	// No pass ran for this list: the result itself is all that says the item is started.
	expect(await notice(list({ [a]: "in_progress", [other]: "pending" }))).not.toContain("was reopened");
	// Nor did it use up the line of a list that still shows the item done.
	expect(await notice()).toContain(`(${ref}) was reopened`);
});

test("an item renamed and reopened in Kata is told under the title the list still has", async () => {
	const { core, ctx, a, ref, sent, notice } = await finished();
	await kata(["reopen", ref, "--json"]);
	await kata(["edit", ref, "--title", title("Renamed"), "--json"]);
	await core.todo.mirror(ctx, sent);
	const said = await notice();
	expect(said).toContain(`(${ref}) was reopened`);
	expect(said).toContain(a);
});

test("a session restored after an outage at the step that starts a reopened item judges it by the list last sent", async () => {
	let down = false;
	const id = `mirrec-${unique()}`, entries: any[] = [];
	const exec: Exec = async (_file, args, opts) => down && (args[0] === "claim" || args[0] === "meta") ? daemonUnavailable() : run(args, opts.cwd, opts.timeout, undefined, opts.input);
	const ctx = { cwd, sessionManager: { getSessionId: () => id, getBranch: () => entries } };
	const first = ompCore({ entries, executable: binary, exec });
	const a = title("Parse"), other = title("Docs");
	await first.todo.mirror(ctx, list({ [a]: "pending", [other]: "pending" }));
	const [ref] = await refsOf(a) as [string];
	await closeRef(ref);
	await first.todo.mirror(ctx, list({ [a]: "completed", [other]: "pending" }));
	await kata(["reopen", ref, "--json"]);
	down = true;
	await first.todo.mirror(ctx, list({ [a]: "in_progress", [other]: "pending" }));
	down = false;
	const restored = ompCore({ entries, executable: binary, exec });
	await restored.session.start(ctx, { wait: 5000 });
	const view = await restored.todo.apply(ctx, "view", {}, { force: true });
	expect(view.text).toContain(a);
	expect(view.text).not.toContain("was reopened");
});

test("a delegated item that is reopened under a done list gets no line", async () => {
  const { ref, sent, notice, core, ctx } = await finished();
  await kata(["reopen", ref, "--json"]);
  await kata(["meta", "set", ref, "omp.subagent_id", "Worker", "--json"]);
  await kata(["meta", "set", ref, "teammate", "worker-abc123", "--json"]);
  await core.todo.mirror(ctx, sent);
  expect(await notice()).not.toContain("was reopened");
});

test("a resumed session does not tell a reopening it already told", async () => {
  const id = `mirrec-${unique()}`, entries: any[] = [];
  const exec: Exec = async (_file, args, opts) => run(args, opts.cwd, opts.timeout, undefined, opts.input);
  const ctx = { cwd, sessionManager: { getSessionId: () => id, getBranch: () => entries } };
  const first = ompCore({ entries, executable: binary, exec });
  const a = title("Parse"), other = title("Docs");
  await first.todo.mirror(ctx, list({ [a]: "pending", [other]: "pending" }));
  const [ref] = await refsOf(a) as [string];
  await closeRef(ref);
  const sent = list({ [a]: "completed", [other]: "pending" });
  await first.todo.mirror(ctx, sent);
  await kata(["reopen", ref, "--json"]);
  await first.todo.mirror(ctx, sent);
  expect((await first.todo.result(ctx, sent)).notice).toContain(`(${ref}) was reopened`);
  await first.todo.mirror(ctx, sent);
  const resumed = ompCore({ entries, executable: binary, exec });
  await resumed.todo.mirror(ctx, sent);
  expect((await resumed.todo.result(ctx, sent)).notice ?? "").not.toContain("was reopened");
});

test("a ticket item reopened, finished and reopened again is told both times", async () => {
  const { core, ctx } = session();
  const made = await kata(["create", title("Ticket reopened twice"), "--json"]);
  const ref = `${PROJECT}#${made.issue.short_id}`, item = `${ref}: ship it`;
  const close = () => text(["close", ref, "--done", "--message", "Closed by the test after the item was ticked, as a merge or a person would.", "--test", "true"]);
  const sent = list({ [item]: "completed" });
  await core.todo.mirror(ctx, list({ [item]: "pending" }));
  await core.todo.mirror(ctx, sent);
  const notice = async () => (await core.todo.result(ctx, sent)).notice ?? "";
  for (let round = 0; round < 2; round++) {
    await close();
    await core.todo.mirror(ctx, sent);
    await kata(["reopen", ref, "--json"]);
    await core.todo.mirror(ctx, sent);
    expect(await notice()).toContain(`(${ref}) was reopened`);
  }
});

test("on a host that names no op, a finished step reopens while the list had work left and is a new issue once it had none", async () => {
  const { core, ctx } = session(real => real, true);
  const [a, other] = [title("Run the tests"), title("Docs")];
  await core.todo.mirror(ctx, list({ [a]: "pending", [other]: "pending" }));
  await closeTask(a);
  await core.todo.mirror(ctx, list({ [a]: "completed", [other]: "pending" }));
  await core.todo.mirror(ctx, list({ [a]: "pending", [other]: "pending" }));
  expect(await statusesOf(a)).toEqual(["open"]);
  await closeTasks(a, other);
  await core.todo.mirror(ctx, list({ [a]: "completed", [other]: "completed" }));
  await core.todo.mirror(ctx, list({ [a]: "pending" }));
  expect(await statusesOf(a)).toEqual(["closed", "open"]);
});

test("a replay that left steps without an issue says which, five titles and the rest counted, once", async () => {
  const names = Array.from({ length: 8 }, (_, at) => title(`Step ${at}`));
  // Kata refuses every create while the daemon answers: the session is not down, and the steps stay without issues.
  const { core, ctx } = session(real => async (file, args, opts) => args[0] === "create" ? internalFailure("boom") : real(file, args, opts));
  core.todo.recovery.begin(list(Object.fromEntries(names.map(name => [name, "pending" as const]))));
  const first = await core.todo.recovery.recover(ctx, 5000);
  for (const name of names.slice(0, 5)) expect(first.line).toContain(`"${name}"`);
  expect(first.line).toContain("and 3 more");
  expect(first.line).not.toContain(names[5]!);
  first.mark();
  expect((await core.todo.recovery.recover(ctx, 5000)).line).toBeUndefined();
});

test("a replay while Kata is out of reach says nothing of the steps left out", async () => {
  const { core, ctx } = session(() => async () => daemonUnavailable());
  core.todo.recovery.begin(list({ [title("Parse")]: "pending" }));
  expect((await core.todo.recovery.recover(ctx, 2000)).line).toBeUndefined();
  expect(core.todo.recovery.saved()).toBeDefined();
});

const closeRef = async (ref: string) => {
  await text(["claim", ref]);
  await text(["close", ref, "--done", "--message", "Closed by the test to show what a list does with a finished step.", "--test", "true"]);
};
const closeTask = async (name: string) => closeRef((await refsOf(name))[0]!);
const closeTasks = async (...names: string[]) => { for (const ref of await refsOf(...names)) await closeRef(ref); };
const mirrored = async (core: ReturnType<typeof session>["core"], ctx: ReturnType<typeof session>["ctx"], statuses: Record<string, NativePhase["tasks"][number]["status"]>) => {
  core.todo.recovery.begin(list(statuses));
  await core.todo.mirror(ctx, list(statuses));
};

test("a step that left the list has no landed entry afterwards, so the record never speaks for it", async () => {
  const { core, ctx } = session();
  const [a, b] = [title("Parse"), title("Docs")];
  await mirrored(core, ctx, { [a]: "pending", [b]: "pending" });
  expect(Object.keys(core.todo.recovery.saved()!.landed).sort()).toEqual([a, b].sort());
  await closeTask(a);
  await mirrored(core, ctx, { [b]: "pending" });
  expect(Object.keys(core.todo.recovery.saved()!.landed)).toEqual([b]);
  expect(Object.keys(core.todo.recovery.saved()!.tried)).toEqual([b]);
});

test("a step a later pass handled stands as that pass left it, so an older landed status never overrides it", async () => {
  const [a, b] = [title("Parse"), title("Docs")];
  const refuseB = (real: Exec): Exec => async (file, args, opts) => args[0] === "create" && args.includes(b) ? daemonUnavailable() : real(file, args, opts);
  const { core, ctx } = session(refuseB);
  await mirrored(core, ctx, { [a]: "pending" });
  await closeTask(a);
  // B cannot be made, so the record survives this pass; A's completed is what the pass left.
  await mirrored(core, ctx, { [a]: "completed", [b]: "pending" });
  expect(core.todo.recovery.saved()!.landed[a]).toBe("completed");
  // An explicit change back to pending reopens it, whatever an earlier pass landed.
  await mirrored(core, ctx, { [a]: "pending", [b]: "pending" });
  expect((await issueOf(a)).status).toBe("open");
});

test("a replay still running when its wait ends says nothing of the steps it is making", async () => {
  const slow = (real: Exec): Exec => async (file, args, opts) => { if (args[0] === "create") await Bun.sleep(300); return real(file, args, opts); };
  const { core, ctx } = session(slow);
  core.todo.recovery.begin(list({ [title("One")]: "pending" }));
  const early = await core.todo.recovery.recover(ctx, 50);
  expect(early.line).toBeUndefined();
  early.mark();
  expect(core.todo.recovery.saved()!.told).toBeUndefined();
});

test("a completed step that will never be made is not named as missing", async () => {
  const [a, b] = [title("Parse"), title("Docs")];
  const { core, ctx } = session(real => async (file, args, opts) => args[0] === "create" ? internalFailure("boom") : real(file, args, opts));
  core.todo.recovery.begin([{ name: "Tasks", tasks: [{ content: a, status: "completed" }, { content: b, status: "pending" }] }]);
  const gap = await core.todo.recovery.recover(ctx, 5000);
  expect(gap.line).toContain(`"${b}"`);
  expect(gap.line).not.toContain(a);
});

test("the order of a list is recorded while Kata is out of reach", async () => {
  const [a, b] = [title("Parse"), title("Docs")];
  const { core, ctx } = session(() => async () => daemonUnavailable());
  await core.todo.mirror(ctx, list({ [a]: "pending", [b]: "pending" }));
  await core.todo.mirror(ctx, list({ [b]: "pending", [a]: "pending" }));
  expect((await core.todo.listed(ctx))?.list[0]?.tasks.map(t => t.content)).toEqual([b, a]);
});

test("a record survives a move of the plan parent inside the interrupted window: its landed steps still stop a step from being made again", async () => {
  const id = `mirrec-${unique()}`, entries: any[] = [];
  const exec: Exec = async (_file, args, opts) => { return run(args, opts.cwd, opts.timeout, undefined, opts.input); };
  const open = (from: any[]) => { const core = ompCore({ entries: from, executable: binary, exec }); return { core, ctx: { cwd, sessionManager: { getSessionId: () => id, getBranch: () => from } } }; };
  const [a, other] = [title("Parse"), title("Docs")];
  const first = open(entries);
  await mirrored(first.core, first.ctx, { [a]: "pending", [other]: "pending" });
  const record = first.core.todo.recovery.saved()!;
  expect(record.landed[a]).toBe("pending");
  // The deadline put the entries back: the parent is still bound, the mirror's memory of the pass is gone.
  const rolledBack = entries.filter(entry => !String(entry.customType).endsWith("state"));
  const parent = record.parent!, target = `moved${unique()}`;
  await kata(["projects", "create", target, "--json"]);
  await kata(["move", parent, target, "--json"]);
  // `kata move` makes the step's issue anew in the target project; that one is closed while the record is waiting.
  const copy = (await kata(["list", "--all", "--status", "open", "--json"])).issues.find((issue: any) => issue.title === a && String(issue.qualified_id ?? "").startsWith(`${target}#`));
  await text(["claim", `${target}#${copy.short_id}`]);
  await text(["close", `${target}#${copy.short_id}`, "--done", "--message", "Closed by the test while the interrupted update's record waits.", "--test", "true"]);
  const second = open(rolledBack);
  second.core.todo.recovery.load(record);
  // The session reads its plan again before the list arrives, which follows the parent to its new project.
  await second.core.todo.apply(second.ctx, "view", {});
  await mirrored(second.core, second.ctx, { [a]: "pending", [other]: "pending" });
  // Neither made again nor reopened.
  const made = (await kata(["list", "--all", "--status", "all", "--json"])).issues.filter((issue: any) => issue.title === a);
  expect(made.map((issue: any) => issue.status)).toEqual(["closed"]);
  // A session that binds after the move has the moved parent saved and no alias for the old ref: the record's uid still names the plan.
  const third = open(rolledBack.filter(entry => !String(entry.customType).endsWith("state")));
  third.core.todo.recovery.load(record);
  await mirrored(third.core, third.ctx, { [a]: "pending", [other]: "pending" });
  expect((await kata(["list", "--all", "--status", "all", "--json"])).issues.filter((issue: any) => issue.title === a).map((issue: any) => issue.status)).toEqual(["closed"]);
});

test("a record for another project's parent with the same short id is not the plan's: its landed steps do not stop this plan from making them", async () => {
  const { core, ctx } = session();
  const [y, x] = [title("Parse"), title("Docs")];
  await mirrored(core, ctx, { [y]: "pending" });
  const own = core.todo.recovery.saved()!;
  const short = own.parent!.split("#")[1];
  core.todo.recovery.load({ parent: `elsewhere#${short}`, parentUid: "01ELSEWHEREELSEWHEREELSE", list: list({ [x]: "pending" }), landed: { [x]: "pending" }, tried: { [x]: "pending" } });
  await mirrored(core, ctx, { [y]: "pending", [x]: "pending" });
  expect(await issueOf(x)).toBeDefined();
  expect(core.todo.recovery.saved()!.parent).toBe(own.parent);
});

// A fresh process whose plan was read without the parent's uid (the first read of it leaves the uid out), so the record's comparison must read the plan again: `slow` delays every read and create after the bind.
async function unreadPlan() {
  const id = `mirrec-${unique()}`, entries: any[] = [];
  const exec: Exec = async (_file, args, opts) => run(args, opts.cwd, opts.timeout, undefined, opts.input);
  const first = ompCore({ entries, executable: binary, exec });
  const firstCtx = { cwd, sessionManager: { getSessionId: () => id, getBranch: () => entries } };
  await mirrored(first, firstCtx, { [title("Parse")]: "pending" });
  const own = first.todo.recovery.saved()!;
  const uid = (await kata(["show", own.parent!, "--json"])).issue.uid as string;
  let slowMs = 0, stripped = false;
  const wrapped: Exec = async (file, args, opts) => {
    if (slowMs && (args[0] === "show" || args[0] === "create")) await Bun.sleep(slowMs);
    const result = await exec(file, args, opts);
    if (!stripped && args[0] === "show" && args[1] === own.parent) { stripped = true; return { ...result, stdout: result.stdout.replace(/"uid":"[^"]*"/, '"uid":""') }; }
    return result;
  };
  const rest = entries.filter(entry => !String(entry.customType).endsWith("state"));
  const core = ompCore({ entries: rest, executable: binary, exec: wrapped });
  const ctx = { cwd, sessionManager: { getSessionId: () => id, getBranch: () => rest } };
  await core.session.start(ctx, { wait: 5000 });
  expect(core.todo.reminder(ctx)?.parent).toBe(own.parent);
  return { core, ctx, own, uid, slow: (ms: number) => { slowMs = ms; } };
}

test("a recovery's plan read and replay share the one wait it was given", async () => {
  const { core, ctx, uid, slow } = await unreadPlan();
  // The record names this plan by uid under a ref the plan does not have: reading the plan settles that, and the replay follows.
  core.todo.recovery.load({ parent: "elsewhere#zzzz", parentUid: uid, list: list({ [title("Docs")]: "pending" }), landed: {}, tried: {} });
  slow(400);
  const started = Date.now();
  await core.todo.recovery.recover(ctx, 600);
  expect(Date.now() - started).toBeLessThan(900);
});

test("a fresh process that reads the plan and finds another parent than the record's drops the record", async () => {
  const { core, ctx, own } = await unreadPlan();
  core.todo.recovery.load({ parent: `elsewhere#${own.parent!.split("#")[1]}`, parentUid: "01ELSEWHEREELSEWHEREELSE", list: list({ [title("Docs")]: "pending" }), landed: {}, tried: {} });
  expect((await core.todo.recovery.recover(ctx, 5000)).line).toBeUndefined();
  expect(core.todo.recovery.saved()).toBeUndefined();
});

test("a replay says which repeated step has no issue while its finished namesake is still in the plan", async () => {
  let failing = false;
  const step = title("Repeated");
  const { core, ctx } = session(real => (file, args, opts) => failing && args[0] === "create" && args.includes(step) ? Promise.resolve({ code: 1, stdout: "", stderr: "create refused by the test", killed: false }) : real(file, args, opts), true);
  await core.todo.mirror(ctx, list({ [step]: "pending" }));
  await closeTask(step);
  await core.todo.mirror(ctx, list({ [step]: "completed" }));
  const repeated = list({ [step]: "pending" });
  core.todo.recovery.begin(repeated);
  failing = true;
  await core.todo.mirror(ctx, repeated);
  expect((await core.todo.recovery.recover(ctx, 20000)).line).toContain(step);
});


test("a step finished during an outage and renamed meanwhile is named to the lead", async () => {
  let down = false;
  const { core, ctx } = session(real => (file, args, opts) => down ? Promise.resolve(daemonUnavailable()) : real(file, args, opts), true);
  const step = title("Parse");
  await core.todo.mirror(ctx, list({ [step]: "pending" }));
  const ref = `${PROJECT}#${(await issueOf(step)).short_id}`;
  down = true;
  await core.todo.mirror(ctx, list({ [step]: "completed" }));
  down = false;
  await kata(["edit", ref, "--title", title("Renamed"), "--json"]);
  await core.todo.mirror(ctx, list({ [step]: "completed" }));
  expect((await core.todo.result(ctx, list({ [step]: "completed" }))).notice).toContain(`${ref} stays open`);
});

test("a deleted ticket is told as deleted, not as one Kata would not show", async () => {
  const { core, ctx } = session();
  const ticket = `${PROJECT}#${(await kata(["create", title("Ticket"), "--force-new", "--json"])).issue.short_id}`;
  await core.todo.mirror(ctx, list({ [`${ticket}: work it`]: "pending" }));
  await kata(["delete", ticket, "--force", "--confirm", `DELETE ${ticket}`, "--json"]);
  expect(await core.session.refreshPlan(ctx)).toBe(true);
});

test("a step removed from the list and reopened by a person is in the plan again, so a list without it is refused", async () => {
  const { core, ctx } = session();
  const [a, b] = [title("Parse"), title("Docs")];
  await core.todo.mirror(ctx, list({ [a]: "pending", [b]: "pending" }));
  const task = await issueOf(a), ref = `${PROJECT}#${task.short_id}`;
  const without = list({ [b]: "pending" });
  await core.todo.mirror(ctx, without);
  expect((await issueOf(a)).status).toBe("closed");
  await text(["reopen", ref]);
  await core.todo.mirror(ctx, without);
  const view = await core.todo.apply(ctx, "view", {}, { force: true });
  expect(view.text).toContain(a);
  expect((await issueOf(a)).metadata["todo.removed"]).toBeUndefined();
  // omp's own list: a new plan that still leaves it out is told to take it in first.
  const refusal = await core.todo.listRefusal(ctx, without, without, { op: "init" });
  expect(refusal).toContain(ref);
  // A whole-list host's list: the item is missing from it.
  const whole = diffTodoList(planOf(view), new Set(), [{ content: b, status: "pending" }], { tool: "todowrite" });
  expect("problems" in whole ? whole.problems.join("\n") : "").toContain(`"${a}"`);
});

// A host whose hook can end at any moment: what its writer last copied, the session's entries and the record, is all the next process has. `cutAt` mirrors a list whose create of
// `step` finds the hook's disk as it then is, and returns that disk; `unsent`: the client is frozen first, so the create never goes out. `next` is a later process over a disk.
function savedSession(wholeList?: true, fail?: (args: string[]) => ReturnType<typeof internalFailure> | undefined) {
  const id = `mirrec-${unique()}`, entries: any[] = [], creates: string[][] = [];
  type Disk = { entries: any[]; record: InterruptedUpdate | undefined };
  let step: string | undefined, unsent = false, disk: Disk | undefined, atCreate: Disk | undefined, writer = true;
  const start = (from: any[]) => {
    const own = structuredClone(from);
    const core = ompCore({ entries: own, executable: binary, wholeList, exec: async (_file, args, opts) => {
      if (args[0] === "create") { creates.push(args); if (step && args.at(-1) === step) atCreate = disk; }
      const failure = fail?.(args);
      if (failure) return failure;
      return run(args, opts.cwd, opts.timeout, undefined, opts.input);
    } });
    return { core, entries: own, ctx: { cwd, sessionManager: { getSessionId: () => id, getBranch: () => own } } };
  };
  const first = start(entries);
  first.core.todo.recovery.writer(async () => {
    if (!writer) return;
    disk = structuredClone({ entries: first.entries, record: first.core.todo.recovery.saved() });
    if (unsent && first.core.todo.recovery.saved()?.sent?.[step!]) { writer = false; first.core.todo.recovery.freeze(); }
  });
  const mirror = async (statuses: Parameters<typeof list>[0]) => { await first.core.todo.mirror(first.ctx, list(statuses)); };
  const cutAt = async (title: string, statuses: Parameters<typeof list>[0], cut: { unsent?: boolean } = {}) => {
    step = title;
    unsent = !!cut.unsent;
    first.core.todo.recovery.begin(list(statuses));
    await mirror(statuses);
    return cut.unsent ? disk : atCreate;
  };
  const next = async (saved: Disk, statuses: Parameters<typeof list>[0], renames: { from: string; to: string }[] = []) => {
    const later = start(saved.entries);
    later.core.todo.recovery.load(saved.record);
    creates.length = 0;
    await later.core.todo.mirror(later.ctx, list(statuses), { renames });
    return later;
  };
  const parent = () => first.entries.findLast((entry: any) => entry.data?.parent)!.data.parent as string;
  return { mirror, cutAt, next, parent, creates };
}

test("the writer's copy names a step before its create goes out, and a later process that loads it neither reopens nor remakes the closed step", async () => {
  const s = savedSession();
  const [a, b] = [title("Count"), title("Sort")];
  await s.mirror({ [a]: "pending" });
  const saved = await s.cutAt(b, { [a]: "pending", [b]: "pending" });
  expect(saved?.record?.tried).toHaveProperty([b]);
  expect(saved?.record?.sent?.[b]).toEqual([]);
  await closeTask(b);
  await s.next(saved!, { [a]: "pending", [b]: "pending" });
  expect(s.creates).toEqual([]);
  expect(await statusesOf(b)).toEqual(["closed"]);
});

test("a step whose create was never sent is made, also when an issue outside the plan has taken its title since", async () => {
  const s = savedSession();
  const [a, b] = [title("Count"), title("Sort")];
  await s.mirror({ [a]: "pending" });
  const saved = await s.cutAt(b, { [a]: "pending", [b]: "pending" }, { unsent: true });
  expect(await statusesOf(b)).toEqual([]);
  await kata(["create", b, "--parent", s.parent(), "--force-new", "--json"]);
  await s.next(saved!, { [a]: "pending", [b]: "pending" });
  // The step's own issue, beside the one somebody else made.
  const made = runs(await allIssues(), b);
  expect(made).toContainEqual(["open", "Tasks"]);
  expect(made).toHaveLength(2);
});

test("a removed step put back by a cut-off pass, and closed since, is left closed", async () => {
  const s = savedSession();
  const [a, b] = [title("Count"), title("Sort")];
  await s.mirror({ [a]: "pending", [b]: "pending" });
  await s.mirror({ [a]: "pending" });
  const saved = await s.cutAt(b, { [a]: "pending", [b]: "pending" });
  expect(await statusesOf(b)).toEqual(["open"]);
  await closeTask(b);
  await s.next(saved!, { [a]: "pending", [b]: "pending" });
  expect(await statusesOf(b)).toEqual(["closed"]);
});

test("a save of the record that fails is logged, and the create goes out", async () => {
  const log = path.join(cwd, `writer-${unique()}.log`);
  const { core, ctx } = session(undefined, undefined, undefined, { [varsOf(settingByName("debugFile")!, "omp")[0]!]: log });
  const [a, b] = [title("Count"), title("Sort")];
  await core.todo.mirror(ctx, list({ [a]: "pending" }));
  core.todo.recovery.writer(async () => { throw new Error("disk full of the test"); });
  core.todo.recovery.begin(list({ [a]: "pending", [b]: "pending" }));
  await core.todo.mirror(ctx, list({ [a]: "pending", [b]: "pending" }));
  expect(await statusesOf(b)).toEqual(["open"]);
  expect(readFileSync(log, "utf8")).toContain("disk full of the test");
});

test("a create waits for the save of the record, and none goes out once the client is frozen while it waits", async () => {
  const creates: string[] = [];
  const { core, ctx } = session(real => async (file, args, opts) => { if (args[0] === "create") creates.push(args.at(-1)!); return real(file, args, opts); });
  const [a, b] = [title("Count"), title("Sort")];
  await core.todo.mirror(ctx, list({ [a]: "pending" }));
  const asked = Promise.withResolvers<void>(), save = Promise.withResolvers<void>();
  core.todo.recovery.writer(() => { asked.resolve(); return save.promise; });
  core.todo.recovery.begin(list({ [a]: "pending", [b]: "pending" }));
  creates.length = 0;
  const pass = core.todo.mirror(ctx, list({ [a]: "pending", [b]: "pending" }));
  try {
    await asked.promise;
    // A create that did not wait for the save reaches Kata within the promise jobs of this turn.
    await new Promise(resolve => setImmediate(resolve));
    expect(creates).toEqual([]);
    core.todo.recovery.freeze();
  } finally { save.resolve(); }
  await pass;
  expect(creates).toEqual([]);
  expect(await statusesOf(b)).toEqual([]);
});

test("a pause of a step whose create the same process replayed from a local plan is still written", async () => {
  let down = false;
  const { core, ctx } = session(real => async (file, args, opts) => down ? daemonUnavailable() : real(file, args, opts));
  const a = title("Count");
  down = true;
  await core.todo.mirror(ctx, list({ [a]: "in_progress" }));
  down = false;
  core.todo.recovery.begin(list({ [a]: "pending" }));
  await core.todo.mirror(ctx, list({ [a]: "pending" }));
  expect((await issueOf(a)).metadata["todo.status"]).toBe("pending");
});

// The statuses of a step's issues after a create that was never sent, then met by a later process with `statuses`: a new plan's repeat of a finished step when `repeat`.
async function unsentThen(status: "completed" | "abandoned", repeat: boolean) {
  const s = savedSession(repeat || undefined);
  const [a, b] = [title("Count"), title("Sort")];
  await s.mirror({ [a]: "pending", ...(repeat ? { [b]: "pending" } : {}) });
  if (repeat) {
    // With nothing left to do, the next list of a whole-list host is a new plan.
    await closeTasks(a, b);
    await s.mirror({ [a]: "completed", [b]: "completed" });
  }
  const saved = await s.cutAt(b, { [a]: "pending", [b]: "pending" }, { unsent: true });
  await s.next(saved!, { [a]: "pending", [b]: status });
  return statusesOf(b);
}

test("a step whose create was never sent, ticked completed since, gets its issue", async () => {
  expect(await unsentThen("completed", false)).toEqual(["open"]);
});

test("a step whose create was never sent, dropped since, gets none", async () => {
  expect(await unsentThen("abandoned", false)).toEqual([]);
});

test("a new plan's repeat whose create was never sent, ticked completed since, gets an issue beside the finished one", async () => {
  expect(await unsentThen("completed", true)).toEqual(["closed", "open"]);
});

test("an earlier issue the record holds for a title does not answer for a later create of it that was never sent", async () => {
  const s = savedSession(true);
  const [a, b] = [title("Count"), title("Sort")];
  await s.cutAt(a, { [a]: "pending", [b]: "pending" });
  // The step leaves the list, and with nothing left to do the next list of a whole-list host is a new plan, whose steps get issues of their own.
  await closeTasks(a, b);
  await s.mirror({ [b]: "completed" });
  const saved = await s.cutAt(a, { [a]: "pending", [b]: "pending" }, { unsent: true });
  await s.next(saved!, { [a]: "completed", [b]: "pending" });
  expect(await statusesOf(a)).toEqual(["closed", "open"]);
});

// A cut-off first plan whose step `a` was made, met after `lose` has taken that step's title from the plan: what a later process then creates.
async function answeredThen(status: "pending" | "completed", lose: (ref: string) => Promise<unknown>) {
  const s = savedSession(true);
  const [a, b] = [title("Count"), title("Sort")];
  const saved = await s.cutAt(b, { [a]: "pending", [b]: "pending" }, { unsent: true });
  await lose(`${PROJECT}#${(await issueOf(a)).short_id}`);
  await s.next(saved!, { [a]: status, [b]: "pending" });
  return { made: s.creates.map(args => args.at(-1)), b };
}

test.each(["pending", "completed"] as const)("a step the record holds an issue for is not made again once that issue is renamed and closed, the list having it %s", async status => {
  const { made, b } = await answeredThen(status, async ref => {
    await text(["edit", ref, "--title", title("Renamed")]);
    await text(["close", ref, "--done", "--message", EARLIER, "--test", "true"]);
  });
  expect(made).toEqual([b]);
});

test("a step the record holds an issue for is not made again once that issue is deleted", async () => {
  const { made, b } = await answeredThen("pending", ref => text(["delete", ref, "--force", "--confirm", `DELETE ${ref}`]));
  expect(made).toEqual([b]);
});

test("a refused step whose retry was cut off before its create keeps the reason Kata gave", async () => {
  let refused: string | undefined;
  const s = savedSession(undefined, args => args[0] === "edit" ? daemonUnavailable() : args[0] === "create" && args.at(-1) === refused ? internalFailure("boom") : undefined);
  const [a, b] = [title("Count"), title("Sort")];
  await s.mirror({ [a]: "pending" });
  refused = b;
  await s.mirror({ [a]: "pending", [b]: "pending" });
  const saved = await s.cutAt(b, { [a]: "pending", [b]: "pending" }, { unsent: true });
  // A rename that meets the outage ends the later pass before any create of its own.
  const renamed = title("Total");
  const later = await s.next(saved!, { [renamed]: "pending", [b]: "completed" }, [{ from: a, to: renamed }]);
  expect(await later.core.todo.listRefusal(later.ctx, list({ [a]: "pending", [b]: "pending" }), list({ [a]: "pending", [b]: "completed" }), { op: "done" })).toContain(b);
});

// Kata is lost at the first call `at` picks, out of the calls of the pass that puts a removed step back, and is back for the next pass. `lands`: that call reaches Kata first.
test.each([
  ["before the reopen", (args: string[]) => args[0] === "reopen", false],
  ["after the reopen landed", (args: string[]) => args[0] === "reopen", true],
] as const)("a removed step put back by a pass that loses Kata %s still ends with an open issue", async (_when, at, lands) => {
  let lost = false, lose = false;
  const { core, ctx } = session(real => async (file, args, opts) => {
    if (lose && at(args)) { lost = true; if (lands) await real(file, args, opts); }
    return lost ? daemonUnavailable() : real(file, args, opts);
  });
  const [a, b] = [title("Count"), title("Sort")];
  await core.todo.mirror(ctx, list({ [a]: "pending", [b]: "pending" }));
  await core.todo.mirror(ctx, list({ [a]: "pending" }));
  lose = true;
  core.todo.recovery.begin(list({ [a]: "pending", [b]: "pending" }));
  await core.todo.mirror(ctx, list({ [a]: "pending", [b]: "pending" }));
  expect(lost).toBe(true);
  lost = lose = false;
  await core.todo.mirror(ctx, list({ [a]: "pending", [b]: "pending" }));
  expect(await statusesOf(b)).toEqual(["open"]);
});

test("a cut-off record of a deleted parent says nothing of the steps of the plan under the next one", async () => {
  const s = savedSession();
  const [a, b] = [title("Count"), title("Sort")];
  // The record on disk has `a` answered and `b` going out; `b` landed after it, and was closed.
  const saved = await s.cutAt(b, { [a]: "pending", [b]: "pending" });
  await closeTask(b);
  const parent = s.parent();
  await text(["delete", parent, "--force", "--confirm", `DELETE ${parent}`]);
  await s.next(saved!, { [a]: "pending", [b]: "completed" });
  // `a` gets an issue under the new parent; the finished `b` is not made again for the old record's sake.
  const made = s.creates.map(args => args.at(-1));
  expect(made).toContain(a);
  expect(made).not.toContain(b);
});
