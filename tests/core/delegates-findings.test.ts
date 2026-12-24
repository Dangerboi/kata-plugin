import { LIMITS } from "../../core/limits";
import { expect, test } from "bun:test";
import { delegatesFixture } from "./delegates-fixture";
import { delegateKeys } from "../../core/model";
import { findingHelpers, settled, todoText, findingLines, expectFinding, type Lead } from "./delegates-findings-helpers";

// The finding line: the lead's next todo result names each settled delegate's finding, and a notice is told once.
const DELEGATE = delegateKeys("omp");
const fixture = delegatesFixture();
const { kata, show, labels, fault, childRef, closeByDelegate } = fixture;
const { withParent, commentsBy, runs, reportsBy } = findingHelpers(fixture);

test("a delegate that wrote its own comment and exited without closing is named in the lead's next todo result, with that comment's handle and no extra read", async () => {
  const a = await withParent(["Build the fa1 widget"]);
  const ref = await childRef(a.parent, "Build the fa1 widget");
  let shows = 0;
  fault.holding = async args => { if (args[0] === "show" && args[1] === ref) shows++; };
  await runs(a, "fa1", "Build the fa1 widget", { own: ["Built it; the notes are here."], report: "Built the fa1 widget." });
  fault.holding = undefined;
  const [mine] = await commentsBy(ref, "mate-fa1");
  expectFinding(findingLines(await todoText(a, "Lead step")), "fa1", "reported on", ref, mine);
  const baseline = shows;
  // The same delegate with no comment of its own needs one more read, for the report it posts.
  const b = await withParent(["Build the fa1b widget"]);
  const refB = await childRef(b.parent, "Build the fa1b widget");
  shows = 0;
  fault.holding = async args => { if (args[0] === "show" && args[1] === refB) shows++; };
  await runs(b, "fa1b", "Build the fa1b widget", { report: "Built the fa1b widget." });
  fault.holding = undefined;
  expect(shows).toBe(baseline + 1);
});

test("the finding line reads: the delegate, what it did, its issue, and the handle ref:suffix of the comment Kata holds", async () => {
  const a = await withParent(["Build the fa0 widget"]);
  const ref = await childRef(a.parent, "Build the fa0 widget");
  await runs(a, "fa0", "Build the fa0 widget", { report: "Built the fa0 widget." });
  const [report] = await commentsBy(ref, "mate-fa0");
  expect(findingLines(await todoText(a, "Lead step"))).toEqual([`Kata: fa0 reported on ${ref}; its finding is ${ref}:${report.handle.slice("c:".length)}`]);
});

test("a delegate told to leave its issue open that closed it anyway is named as having finished it", async () => {
  const a = await withParent(["Build the fa0b widget"]);
  const ref = await childRef(a.parent, "Build the fa0b widget");
  await a.delegates.apply(a.started("fa0b", "Build the fa0b widget. Leave the Kata issue open."));
  await closeByDelegate(ref, "mate-fa0b");
  await a.delegates.apply({ type: "reported", id: "fa0b", text: "Built the fa0b widget." });
  await a.delegates.apply({ type: "exited", id: "fa0b", outcome: "completed" });
  expect(findingLines(await todoText(a, "Lead step"))).toEqual([expect.stringContaining(`fa0b finished ${ref}`)]);
});

test("a delegate that left no comment gets its posted report named, by the comment the post returned", async () => {
  const a = await withParent(["Build the fa2 widget"]);
  const ref = await childRef(a.parent, "Build the fa2 widget");
  await runs(a, "fa2", "Build the fa2 widget", { report: "Built the fa2 widget; all green." });
  const [report] = await commentsBy(ref, "mate-fa2");
  expect(report.body).toStartWith("Report from subagent fa2");
  expectFinding(findingLines(await todoText(a, "Lead step")), "fa2", "reported on", ref, report);
});

test("a delegate with two comments of its own is named by the newest, and its body never reaches the line", async () => {
  const a = await withParent(["Build the fa3 widget"]);
  const ref = await childRef(a.parent, "Build the fa3 widget");
  await runs(a, "fa3", "Build the fa3 widget", { own: ["First: a & b", "Second: <done> & verified"], report: "Built it." });
  const mine = await commentsBy(ref, "mate-fa3");
  expect(mine).toHaveLength(2);
  const lines = findingLines(await todoText(a, "Lead step"));
  expectFinding(lines, "fa3", "reported on", ref, mine[1]);
  expect(lines[0]).not.toMatch(/[<&]/);
});

test("a delegate that closed its own issue after a comment is named by that comment", async () => {
  const a = await withParent(["Build the fa4 widget"]);
  const ref = await childRef(a.parent, "Build the fa4 widget");
  await a.delegates.apply(a.started("fa4", "Build the fa4 widget"));
  await kata(["comment", ref, "--teammate", "mate-fa4", "--body", "All done, closing.", "--json"]);
  await closeByDelegate(ref, "mate-fa4");
  await a.delegates.apply({ type: "exited", id: "fa4", outcome: "completed" });
  const [mine] = await commentsBy(ref, "mate-fa4");
  expectFinding(findingLines(await todoText(a, "Lead step")), "fa4", "finished", ref, mine);
});

test("a delegate that closed with a message and no comment gets its report posted and named", async () => {
  const a = await withParent(["Build the fa5 widget"]);
  const ref = await childRef(a.parent, "Build the fa5 widget");
  await a.delegates.apply(a.started("fa5", "Build the fa5 widget"));
  await closeByDelegate(ref, "mate-fa5");
  await a.delegates.apply({ type: "reported", id: "fa5", text: "Closed it; the widget is built." });
  await a.delegates.apply({ type: "exited", id: "fa5", outcome: "completed" });
  const [report] = (await commentsBy(ref, "mate-fa5")).filter((c: any) => c.body.startsWith("Report from subagent"));
  expectFinding(findingLines(await todoText(a, "Lead step")), "fa5", "finished", ref, report);
});

test("two delegates that settle before the lead's next todo call get one line each, in the order they settled, and a second call repeats neither", async () => {
  const a = await withParent(["Build the fa6 widget", "Build the fa6b widget"]);
  const ref = await childRef(a.parent, "Build the fa6 widget"), refB = await childRef(a.parent, "Build the fa6b widget");
  await runs(a, "fa6", "Build the fa6 widget", { report: "First built." });
  await runs(a, "fa6b", "Build the fa6b widget", { report: "Second built." });
  const [one] = await commentsBy(ref, "mate-fa6"), [two] = await commentsBy(refB, "mate-fa6b");
  const lines = findingLines(await todoText(a, "Lead step"));
  expect(lines).toHaveLength(2);
  expectFinding([lines[0]!], "fa6", "reported on", ref, one);
  expectFinding([lines[1]!], "fa6b", "reported on", refB, two);
  expect(findingLines(await todoText(a, "Lead step two"))).toEqual([]);
});

test("a view result carries the finding line once, and the next todo result does not repeat it", async () => {
  const a = await withParent(["Build the fa7 widget"]);
  await runs(a, "fa7", "Build the fa7 widget", { report: "Built." });
  expect(findingLines((await a.view()).text)).toHaveLength(1);
  expect(findingLines((await a.view()).text)).toEqual([]);
  expect(findingLines(await todoText(a, "Lead step"))).toEqual([]);
});

test("a delegate's own todo result never carries the lead's finding line", async () => {
  const a = await withParent(["Build the fa8 widget", "Build the fa8b widget"]);
  await runs(a, "fa8", "Build the fa8 widget", { report: "Built." });
  await a.delegates.apply(a.started("fa8b", "Build the fa8b widget"));
  expect(findingLines(await a.delegate("fa8b").unassigned())).toEqual([]);
  expect(findingLines((await a.delegate("fa8b").todo("view", {})).text)).toEqual([]);
  expect(findingLines(await todoText(a, "Lead step"))).toHaveLength(1);
});

test("a follow-up's new report replaces the finding and is named once; the first one is not named again", async () => {
  const a = await withParent(["Build the fa9 widget"]);
  const ref = await childRef(a.parent, "Build the fa9 widget");
  await runs(a, "fa9", "Build the fa9 widget", { report: "First pass." });
  expect(findingLines(await todoText(a, "Lead step"))).toHaveLength(1);
  await a.delegates.apply(a.started("fa9", "Build the fa9 widget"));
  await a.delegates.apply({ type: "ranTool", id: "fa9" });
  await a.delegates.apply({ type: "reported", id: "fa9", text: "Second pass." });
  await a.delegates.apply({ type: "exited", id: "fa9", outcome: "completed" });
  const newest = (await commentsBy(ref, "mate-fa9")).filter((c: any) => c.body.startsWith("Report from subagent")).at(-1);
  expect(newest.body).toContain("Second pass.");
  expectFinding(findingLines(await todoText(a, "Lead step two")), "fa9", "reported on", ref, newest);
  expect(findingLines(await todoText(a, "Lead step three"))).toEqual([]);
});

test("a settle that fails after its report was posted is retried and names the same comment once", async () => {
  const a = await withParent(["Build the fb1 widget"]);
  const ref = await childRef(a.parent, "Build the fb1 widget");
  await a.delegates.apply(a.started("fb1", "Build the fb1 widget"));
  await a.delegates.apply({ type: "ranTool", id: "fb1" });
  await a.delegates.apply({ type: "reported", id: "fb1", text: "Built fb1." });
  // The report lands, then the exit note's comment fails: the settle runs again and posts the same keyed report.
  let notes = 0;
  fault.failing = args => args[0] === "comment" && args.includes("--idempotency-key") && args.some(x => x.includes("-settle:")) && notes++ === 0;
  await a.delegates.apply({ type: "exited", id: "fb1", outcome: "completed" });
  await a.core.session.stop(a.ctx, []);
  fault.failing = undefined;
  const reports = (await commentsBy(ref, "mate-fb1")).filter((c: any) => c.body.startsWith("Report from subagent"));
  expect(reports).toHaveLength(1);
  const lines = findingLines(await todoText(a, "Lead step"));
  expectFinding(lines, "fb1", "reported on", ref, reports[0]);
});

test("a report Kata already holds under its key with a shorter body settles the delegate instead of staying owed", async () => {
  const a = await withParent(["Build the fb3 widget"]);
  const ref = await childRef(a.parent, "Build the fb3 widget");
  await a.delegates.apply(a.started("fb3", "Build the fb3 widget"));
  await a.delegates.apply({ type: "ranTool", id: "fb3" });
  await a.delegates.apply({ type: "reported", id: "fb3", text: "Built fb3, in full." });
  // A host that exited mid-write left a shortened copy of the report under the key the settle's retry will use.
  let planted = false;
  fault.holding = async args => {
    const at = args.indexOf("--idempotency-key");
    if (args[0] !== "comment" || at < 0 || !args[at + 1].includes("-report:") || planted) return;
    planted = true;
    await kata(["comment", ref, "--teammate", "mate-fb3", "--idempotency-key", args[at + 1], "--body", "Report from subagent fb3: Built", "--json"]);
  };
  await a.delegates.apply({ type: "exited", id: "fb3", outcome: "completed" });
  fault.holding = undefined;
  expect(planted).toBe(true);
  expect(settled(a, "fb3")).toBe(true);
  expect(labels(await show(ref))).toContain("needs-review");
});

test("a read that fails after the report was posted still settles the delegate, with no line and no saved finding", async () => {
  const a = await withParent(["Build the fb2 widget"]);
  const ref = await childRef(a.parent, "Build the fb2 widget");
  await a.delegates.apply(a.started("fb2", "Build the fb2 widget"));
  await a.delegates.apply({ type: "ranTool", id: "fb2" });
  await a.delegates.apply({ type: "reported", id: "fb2", text: "Built fb2." });
  // Only the read that follows the report's post fails: the settle's later comment and reads go through.
  let posted = false, refused = false;
  fault.holding = async args => { if (args[0] === "comment" && !refused) posted = true; };
  fault.failing = args => { const hit = posted && args[0] === "show" && args[1] === ref; if (hit) { posted = false; refused = true; } return hit; };
  await a.delegates.apply({ type: "exited", id: "fb2", outcome: "completed" });
  fault.holding = fault.failing = undefined;
  expect(settled(a, "fb2")).toBe(true);
  expect(findingLines(await todoText(a, "Lead step"))).toEqual([]);
});

// A read after the report's post that Kata cut short, or that lacks the posted comment, gives no handle: the settle completes, nothing is named or saved.
for (const [what, change] of [
  ["comments_truncated", (shown: any) => ({ ...shown, comments_truncated: true })],
  ["a comment list without the posted one", (shown: any) => ({ ...shown, comments: [] })],
] as const) test(`a read with ${what} after the report's post names nothing and saves no finding`, async () => {
  const a = await withParent([`Build the fd1 ${what.length} widget`]);
  const title = `Build the fd1 ${what.length} widget`, ref = await childRef(a.parent, title), name = `fd1${what.length}`;
  let posted = false;
  fault.rewrite = (args, out) => {
    if (args[0] === "comment") posted = true;
    if (!posted || args[0] !== "show" || args[1] !== ref || out.code) return out;
    return { ...out, stdout: JSON.stringify(change(JSON.parse(out.stdout))) };
  };
  await runs(a, name, title, { report: "Built it." });
  fault.rewrite = undefined;
  expect(await reportsBy(ref, `mate-${name}`)).toHaveLength(1);
  expect(findingLines(await todoText(a, "Lead step"))).toEqual([]);
});

test("a delegate that left no comment and no report is not named", async () => {
  const a = await withParent(["Build the fb3 widget"]);
  const ref = await childRef(a.parent, "Build the fb3 widget");
  await runs(a, "fb3", "Build the fb3 widget");
  expect(await commentsBy(ref, "mate-fb3")).toEqual([]);
  expect(findingLines(await todoText(a, "Lead step"))).toEqual([]);
});

test("a plugin report written earlier under the delegate's teammate is not its own comment: the follow-up report still posts and is named", async () => {
  const a = await withParent(["Build the fb4 widget"]);
  const ref = await childRef(a.parent, "Build the fb4 widget");
  await a.delegates.apply(a.started("fb4", "Build the fb4 widget"));
  await kata(["comment", ref, "--teammate", "mate-fb4", "--body", "Report from subagent fb4:\n\nEarlier text.", "--json"]);
  await a.delegates.apply({ type: "ranTool", id: "fb4" });
  await a.delegates.apply({ type: "reported", id: "fb4", text: "Built fb4." });
  await a.delegates.apply({ type: "exited", id: "fb4", outcome: "completed" });
  const reports = (await commentsBy(ref, "mate-fb4")).filter((c: any) => c.body.startsWith("Report from subagent"));
  expect(reports).toHaveLength(2);
  expectFinding(findingLines(await todoText(a, "Lead step")), "fb4", "reported on", ref, reports[1]);
});

test("a lead that never calls todo again sees nothing else: no inbox message and no extra comment on its issue", async () => {
  const a = await withParent(["Build the fb5 widget"]);
  const ref = await childRef(a.parent, "Build the fb5 widget");
  await runs(a, "fb5", "Build the fb5 widget", { report: "Built." });
  expect(JSON.stringify((await show(ref)).comments)).not.toContain("its finding is");
  expect(findingLines(await a.core.session.stop(a.ctx, []) ?? "")).toEqual([]);
});

for (const [outcome, word] of [["failed", "failed and reported on"], ["aborted", "was aborted and reported on"]] as const) test(`a delegate that ${outcome} is named as "${word}" with its finding's handle`, async () => {
  const a = await withParent([`Build the fc-${outcome} widget`]);
  const title = `Build the fc-${outcome} widget`, ref = await childRef(a.parent, title);
  await runs(a, `fc-${outcome}`, title, { report: "Stopped half way.", outcome });
  const [report] = await commentsBy(ref, `mate-fc-${outcome}`);
  expectFinding(findingLines(await todoText(a, "Lead step")), `fc-${outcome}`, word, ref, report);
});

test("a delegate whose issue another delegate took over before it exited still leaves its report there, and it is named", async () => {
  const a = await withParent(["Build the fc3 widget"]);
  const ref = await childRef(a.parent, "Build the fc3 widget");
  await a.delegates.apply(a.started("fc3", "Build the fc3 widget"));
  await kata(["meta", "set", ref, DELEGATE.subagent, "someone-else", "--json"]);
  await a.delegates.apply({ type: "reported", id: "fc3", text: "Tried." });
  await a.delegates.apply({ type: "exited", id: "fc3", outcome: "completed" });
  const [report] = await commentsBy(ref, "mate-fc3");
  expect(report.body).toContain("Tried.");
  expectFinding(findingLines(await todoText(a, "Lead step")), "fc3", "reported on", ref, report);
  expect((await show(ref)).issue.metadata[DELEGATE.subagent]).toBe("someone-else");
});

test("a follow-up that rolls back an idle assignment still names its posted report", async () => {
  const a = await withParent(["Build the fc4 widget"]);
  const ref = await childRef(a.parent, "Build the fc4 widget");
  await runs(a, "fc4", "Build the fc4 widget", { report: "First pass." });
  await todoText(a, "Lead step");
  await a.delegates.apply(a.started("fc4", "Build the fc4 widget"));
  await a.delegates.apply({ type: "reported", id: "fc4", text: "Only an answer, no tool run." });
  await a.delegates.apply({ type: "exited", id: "fc4", outcome: "completed" });
  const newest = (await commentsBy(ref, "mate-fc4")).filter((c: any) => c.body.startsWith("Report from subagent")).at(-1);
  expect(newest.body).toContain("Only an answer");
  expectFinding(findingLines(await todoText(a, "Lead step two")), "fc4", "reported on", ref, newest);
});

test("a Kata outage during the settle names nothing until the retry has posted the report and read it back", async () => {
  const a = await withParent(["Build the fc5 widget"]);
  const ref = await childRef(a.parent, "Build the fc5 widget");
  await a.delegates.apply(a.started("fc5", "Build the fc5 widget"));
  await a.delegates.apply({ type: "ranTool", id: "fc5" });
  await a.delegates.apply({ type: "reported", id: "fc5", text: "Built fc5." });
  fault.unreachable = args => args[0] === "comment";
  await a.delegates.apply({ type: "exited", id: "fc5", outcome: "completed" });
  expect(findingLines(await todoText(a, "Lead step"))).toEqual([]);
  fault.unreachable = undefined;
  await a.core.session.stop(a.ctx, []);
  const [report] = await commentsBy(ref, "mate-fc5");
  expectFinding(findingLines(await todoText(a, "Lead step two")), "fc5", "reported on", ref, report);
});

// Notices about a delegate are told by what they are about, not by a key the session may trim.
const fillToldKeys = async (a: Lead, prefix: string) => {
  for (let i = 0; i < LIMITS.toldNoticeKeys + 20; i++) a.core.todo.tell(a.ctx, `${prefix}:${i}`, `Kata: filler ${prefix} ${i}.`);
  await a.view();
};

test("a finding is told once however many other notices the session has told", async () => {
  const a = await withParent(["Build the fz1 widget"]);
  const ref = await childRef(a.parent, "Build the fz1 widget");
  await runs(a, "fz1", "Build the fz1 widget", { report: "Built the fz1 widget." });
  expectFinding(findingLines(await todoText(a, "Lead step")), "fz1", "reported on", ref, (await commentsBy(ref, "mate-fz1"))[0]);
  await fillToldKeys(a, "fz1");
  expect(findingLines(await todoText(a, "Lead step two"))).toEqual([]);
});

test("a delegate that fails before any tool again with the same reason is told again, and each only once", async () => {
  const a = await withParent(["Build the fz2 widget"]);
  const failures = async (task: string) => (await todoText(a, task)).split("\n").filter(line => line.includes("boom fz2"));
  await a.delegates.apply(a.started("fz2", "Build the fz2 widget"));
  await a.delegates.apply({ type: "exited", id: "fz2", outcome: "failed", reason: "boom fz2" });
  expect(await failures("Lead step")).toHaveLength(1);
  await fillToldKeys(a, "fz2");
  expect(await failures("Lead step two")).toHaveLength(0);
  await a.delegates.woken("fz2");
  await a.delegates.apply({ type: "exited", id: "fz2", outcome: "failed", reason: "boom fz2" });
  expect(await failures("Lead step three")).toHaveLength(1);
  expect(await failures("Lead step three")).toHaveLength(0);
});
