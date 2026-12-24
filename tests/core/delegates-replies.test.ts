import { LIMITS } from "../../core/limits";
import { expect, test } from "bun:test";
import { EVIDENCE, MESSAGE } from "../support/kata-fixture";
import { delegatesFixture } from "./delegates-fixture";
import { findingHelpers, settled, todoText, findingLines, expectFinding } from "./delegates-findings-helpers";

// A follow-up's report and the exit note as replies to the delegate's earlier report.
const fixture = delegatesFixture();
const { kata, show, fault, childRef, withSnapshot, resume } = fixture;
const { withParent, commentsBy, runs, reportsBy, followUp } = findingHelpers(fixture);

test("a follow-up's report is a reply to the delegate's earlier report, the first report and the exit note's target stay as they were, and the finding moves to the reply", async () => {
  const a = await withParent(["Build the fg1 widget"]);
  const ref = await childRef(a.parent, "Build the fg1 widget");
  await runs(a, "fg1", "Build the fg1 widget", { report: "First pass." });
  await todoText(a, "Lead step");
  await followUp(a, "fg1", "Build the fg1 widget", "Second pass.");
  const [first, second] = await reportsBy(ref, "mate-fg1");
  expect(first.reply_to_uid).toBeUndefined();
  expect(second.body).toContain("Second pass.");
  expect(second.reply_to_uid).toBe(first.uid);
  expectFinding(findingLines(await todoText(a, "Lead step two")), "fg1", "reported on", ref, second);
});

test("a follow-up run in which the delegate also wrote a comment is named by the newest comment under its teammate, which is the report the settle posted after it", async () => {
  const a = await withParent(["Build the fg1b widget"]);
  const ref = await childRef(a.parent, "Build the fg1b widget");
  await runs(a, "fg1b", "Build the fg1b widget", { report: "First pass." });
  await todoText(a, "Lead step");
  await a.delegates.apply(a.started("fg1b", "Build the fg1b widget"));
  await a.delegates.apply({ type: "ranTool", id: "fg1b" });
  await kata(["comment", ref, "--teammate", "mate-fg1b", "--body", "Second pass, in my own words.", "--json"]);
  await a.delegates.apply({ type: "reported", id: "fg1b", text: "Second pass." });
  await a.delegates.apply({ type: "exited", id: "fg1b", outcome: "completed" });
  const [first, own, newest] = (await commentsBy(ref, "mate-fg1b")).filter((c: any) => !c.body.includes("without closing its Kata issue"));
  expect(first.body).toStartWith("Report from subagent");
  expect(own.body).toBe("Second pass, in my own words.");
  expect(newest.body).toContain("Second pass.");
  expectFinding(findingLines(await todoText(a, "Lead step two")), "fg1b", "reported on", ref, newest);
});

test("a follow-up after a delegate's own comment replies to that comment", async () => {
  const a = await withParent(["Build the fg2 widget"]);
  const ref = await childRef(a.parent, "Build the fg2 widget");
  await runs(a, "fg2", "Build the fg2 widget", { own: ["Built it; notes here."] });
  const [mine] = await commentsBy(ref, "mate-fg2");
  await todoText(a, "Lead step");
  await followUp(a, "fg2", "Build the fg2 widget", "More to say.");
  const [report] = await reportsBy(ref, "mate-fg2");
  expect(report.reply_to_uid).toBe(mine.uid);
});

test("the exit note of a delegate that left its issue open is a reply to its report", async () => {
  const a = await withParent(["Build the fg3 widget"]);
  const ref = await childRef(a.parent, "Build the fg3 widget");
  await runs(a, "fg3", "Build the fg3 widget", { report: "Built fg3." });
  const [report] = await reportsBy(ref, "mate-fg3");
  const note = ((await show(ref)).comments ?? []).find((c: any) => c.body.includes("without closing its Kata issue"));
  expect(note.reply_to_uid).toBe(report.uid);
  expect(report.reply_to_uid).toBeUndefined();
});

test("a follow-up whose earlier handle was never read is posted plain", async () => {
  const a = await withParent(["Build the fg4 widget"]);
  const ref = await childRef(a.parent, "Build the fg4 widget");
  await a.delegates.apply(a.started("fg4", "Build the fg4 widget"));
  await a.delegates.apply({ type: "ranTool", id: "fg4" });
  await a.delegates.apply({ type: "reported", id: "fg4", text: "First." });
  let posted = false, refused = false;
  fault.holding = async args => { if (args[0] === "comment" && !refused) posted = true; };
  fault.failing = args => { const hit = posted && args[0] === "show" && args[1] === ref; if (hit) { posted = false; refused = true; } return hit; };
  await a.delegates.apply({ type: "exited", id: "fg4", outcome: "completed" });
  fault.holding = fault.failing = undefined;
  await followUp(a, "fg4", "Build the fg4 widget", "Second.");
  const reports = await reportsBy(ref, "mate-fg4");
  expect(reports).toHaveLength(2);
  expect(reports[1].reply_to_uid).toBeUndefined();
});

test("a follow-up whose earlier comment Kata cannot find posts its report plain and surfaces no error", async () => {
  const a = await withParent(["Build the fg5 widget"]);
  const ref = await childRef(a.parent, "Build the fg5 widget");
  await runs(a, "fg5", "Build the fg5 widget", { report: "First." });
  const gone = withSnapshot(a.entries, record => { record.finding.handle = `${ref}:zzzzzz`; });
  const b = Object.assign(await resume(a, { entries: gone }), { parent: a.parent });
  await followUp(b, "fg5", "Build the fg5 widget", "Second.");
  const reports = await reportsBy(ref, "mate-fg5");
  expect(reports).toHaveLength(2);
  expect(reports[1].body).toContain("Second.");
  expect(reports[1].reply_to_uid).toBeUndefined();
});

test("a follow-up whose earlier report sits on an issue that was closed since posts nothing on it", async () => {
  const a = await withParent(["Build the fg6b widget"]);
  const ref = await childRef(a.parent, "Build the fg6b widget");
  await runs(a, "fg6b", "Build the fg6b widget", { report: "First." });
  await a.view();
  await kata(["close", ref, "--done", "--message", MESSAGE, ...EVIDENCE.flatMap(e => ["--evidence", e]), "--json"]);
  const attempts: string[][] = [];
  fault.holding = async args => { if (args[0] === "comment" && args.some(x => x.includes("Second, after the close."))) attempts.push(args); };
  await followUp(a, "fg6b", "Build the fg6b widget", "Second, after the close.");
  fault.holding = undefined;
  expect(attempts).toEqual([]);
  expect((await reportsBy(ref, "mate-fg6b")).filter((c: any) => c.body.includes("Second, after the close."))).toEqual([]);
});

test("a follow-up that repeats a reply already made to its target posts plain instead of being dropped", async () => {
  const a = await withParent(["Build the fg6 widget"]);
  const ref = await childRef(a.parent, "Build the fg6 widget");
  await runs(a, "fg6", "Build the fg6 widget", { report: "First." });
  const [first] = await reportsBy(ref, "mate-fg6");
  await kata(["comment", ref, "--teammate", "mate-fg6", "--reply", first.handle, "--body", "An earlier answer to it.", "--json"]);
  await followUp(a, "fg6", "Build the fg6 widget", "Second.");
  const posted = (await reportsBy(ref, "mate-fg6")).filter((c: any) => c.body.includes("Second."));
  expect(posted).toHaveLength(1);
  expect(posted[0].reply_to_uid).toBeUndefined();
});

test("an outage while a follow-up's reply posts is retried at the next settle and the report lands once, as a reply", async () => {
  const a = await withParent(["Build the fg7 widget"]);
  const ref = await childRef(a.parent, "Build the fg7 widget");
  await runs(a, "fg7", "Build the fg7 widget", { report: "First." });
  const [first] = await reportsBy(ref, "mate-fg7");
  await todoText(a, "Lead step");
  fault.unreachable = args => args[0] === "comment";
  await followUp(a, "fg7", "Build the fg7 widget", "Second.");
  expect((await reportsBy(ref, "mate-fg7")).filter((c: any) => c.body.includes("Second."))).toEqual([]);
  fault.unreachable = undefined;
  await a.core.session.stop(a.ctx, []);
  const posted = (await reportsBy(ref, "mate-fg7")).filter((c: any) => c.body.includes("Second."));
  expect(posted).toHaveLength(1);
  expect(posted[0].reply_to_uid).toBe(first.uid);
});

// A held report is bounded by every path that sets it from events (the first fold of a settle trims it before a failed settle holds the result again), so a record
// holding more than the limit with no newer report is set up on the store, as a snapshot saved before the limit applied would restore it.
test("reports held back with no newer report are posted cut to the report limit", async () => {
  const a = await withParent(["Build the fh1 widget"]);
  const ref = await childRef(a.parent, "Build the fh1 widget");
  await a.delegates.apply(a.started("fh1", "Build the fh1 widget", { isTeammate: true }));
  await a.delegates.apply({ type: "ranTool", id: "fh1" });
  a.store.get("fh1")!.held = `${"a".repeat(100_000)}\n\n${"b".repeat(100_000)}`;
  await a.delegates.apply({ type: "exited", id: "fh1", outcome: "aborted" });
  const [report, ...others] = await reportsBy(ref, "mate-fh1");
  expect(others).toEqual([]);
  const limit = LIMITS.reportChars;
  expect(report.body.endsWith(`\n\n(cut at ${limit} characters)`)).toBe(true);
  expect(report.body).toContain("a".repeat(100_000));
  expect(report.body.length).toBeLessThan(limit + 200);
});

test("a settle retried after a follow-up's reply landed finds that reply again and posts nothing twice", async () => {
  const a = await withParent(["Build the fg8 widget"]);
  const ref = await childRef(a.parent, "Build the fg8 widget");
  await runs(a, "fg8", "Build the fg8 widget", { report: "First." });
  const [first] = await reportsBy(ref, "mate-fg8");
  await todoText(a, "Lead step");
  await a.delegates.apply(a.started("fg8", "Build the fg8 widget"));
  await a.delegates.apply({ type: "ranTool", id: "fg8" });
  await a.delegates.apply({ type: "reported", id: "fg8", text: "Second." });
  // The reply lands, then the exit note's comment fails: the settle runs again and posts the same keyed report.
  let notes = 0;
  fault.failing = args => args[0] === "comment" && args.some(x => x.includes("-settle:")) && notes++ === 0;
  await a.delegates.apply({ type: "exited", id: "fg8", outcome: "completed" });
  fault.failing = undefined;
  await a.view();
  const reports = await reportsBy(ref, "mate-fg8");
  expect(reports).toHaveLength(2);
  expect(reports[1].reply_to_uid).toBe(first.uid);
  expect(settled(a, "fg8")).toBe(true);
});

test("a delegate's first report is a plain comment", async () => {
  const a = await withParent(["Build the fg9 widget"]);
  const ref = await childRef(a.parent, "Build the fg9 widget");
  await runs(a, "fg9", "Build the fg9 widget", { report: "First." });
  expect((await reportsBy(ref, "mate-fg9"))[0].reply_to_uid).toBeUndefined();
});

test("a follow-up that rolls back an idle assignment posts its report as a reply", async () => {
  const a = await withParent(["Build the fh1 widget"]);
  const ref = await childRef(a.parent, "Build the fh1 widget");
  await runs(a, "fh1", "Build the fh1 widget", { report: "First pass." });
  const [first] = await reportsBy(ref, "mate-fh1");
  await todoText(a, "Lead step");
  await followUp(a, "fh1", "Build the fh1 widget", "Only an answer.", false);
  const newest = (await reportsBy(ref, "mate-fh1")).at(-1);
  expect(newest.body).toContain("Only an answer.");
  expect(newest.reply_to_uid).toBe(first.uid);
});
