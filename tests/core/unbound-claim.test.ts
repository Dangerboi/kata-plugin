import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { delegatesFixture } from "./delegates-fixture";
import { unique } from "../support/kata-fixture";
import { testKataMeets } from "../support/kata-version";
import { daemonUnavailable } from "../support/kata-errors";

// A shell claim the plugin does not read as binding: a delegate adopts the issue instead of opening a parent, and the lead is told it did not bind.
const { kata, run, cwd, show, fault, sessionParents, lead, LEAD, ticketRef, reportsOf, resume } = delegatesFixture();
// A claim by the lead's actor, with the teammate mark the plugin's own writes give an issue it holds.
const claim = async (ref: string) => { await kata(["claim", ref, "--json"]); await kata(["meta", "set", ref, "teammate", LEAD, "--json"]); };

const claimResult = (a: ReturnType<typeof lead>, command: string, exit = 0, content = "") =>
  a.core.tools.result(a.ctx, { shell: { command }, content, isError: exit !== 0, details: { exitCode: exit } });

test("a piped claim is adopted for an untracked delegate: its report lands on the claimed issue and no automatic parent is made", async () => {
  const a = lead(); await a.view();
  const ref = await ticketRef("Claimed by pipe");
  await claim(ref);
  await claimResult(a, `kata claim ${ref} --if-unowned | tail -1`);
  await a.scout("pipe-scout", "The layout is flat.");
  expect(await sessionParents("omp", a.id, true)).toEqual([]);
  const reports = (await reportsOf(ref)).map(c => c.body);
  expect(reports).toHaveLength(1);
  expect(reports[0]).toContain("pipe-scout");
  expect(reports[0]).toContain("The layout is flat.");
});

test("a claim whose command failed after Kata applied it is adopted too", async () => {
  const a = lead(); await a.view();
  const ref = await ticketRef("Claimed then timed out");
  await claim(ref);
  await claimResult(a, `kata claim ${ref}`, 7);
  await a.scout("late-scout", "Two folders.");
  expect(await sessionParents("omp", a.id, true)).toEqual([]);
  expect((await reportsOf(ref)).map(c => c.body)).toHaveLength(1);
});

test("a claim Kata refused (exit 5, also for the same actor's other session) or whose piped output says so is never adopted", async () => {
  const a = lead(); await a.view();
  const ref = await ticketRef("Held by the other session"), missing = await ticketRef("Piped refusal");
  await claim(ref); await claim(missing);
  await claimResult(a, `kata claim ${ref} --if-unowned`, 5, "ERR claim already_claimed");
  await claimResult(a, `kata claim ${missing} | tail -1`, 0, "ERR claim already_claimed");
  await a.scout("refused-scout", "Nothing.");
  const [parent] = await sessionParents("omp", a.id, true);
  expect(parent).toBeDefined();
  expect(await reportsOf(ref)).toEqual([]);
  expect(await reportsOf(missing)).toEqual([]);
});

test("a text-only claim result that shows Kata's refusal is never adopted", async () => {
  const a = lead(); await a.view();
  const ref = await ticketRef("Refused in text");
  await claim(ref);
  await a.core.tools.result(a.ctx, { shell: { command: `kata claim ${ref} --if-unowned --agent` }, content: "ERR claim conflict: issue is already assigned to lead-actor\n", details: { exitCode: null } });
  await a.scout("text-scout", "Nothing.");
  const [parent] = await sessionParents("omp", a.id, true);
  expect(parent).toBeDefined();
  expect(await reportsOf(ref)).toEqual([]);
});

test("a claim of an issue another actor owns is not adopted: the delegate gets an automatic parent", async () => {
  const a = lead(); await a.view();
  const ref = await ticketRef("Owned by someone else");
  await kata(["assign", ref, "other-actor", "--json"]);
  await claimResult(a, `kata claim ${ref} | tail -1`);
  await a.scout("other-scout", "Nothing to see.");
  const [parent] = await sessionParents("omp", a.id, true);
  expect(parent).toBeDefined();
  expect(await reportsOf(ref)).toEqual([]);
  expect((await reportsOf(parent.qualified_id)).map(c => c.body)).toHaveLength(1);
  expect((await show(ref)).issue.owner).toBe("other-actor");
});

test("a piped claim is told once, with the ref, why and how to bind, and the todo result does not repeat it", async () => {
  const a = lead(); await a.view();
  const ref = await ticketRef("Told once");
  await claim(ref);
  await claimResult(a, `kata claim ${ref} | tail -1`);
  const line = a.core.tools.unboundClaim(a.ctx);
  expect(line).toContain(ref);
  expect(line).toContain("todo init");
  expect(line).toContain("kata claim");
  expect(a.core.tools.unboundClaim(a.ctx)).toBeUndefined();
  await a.core.todo.apply(a.ctx, "init", { items: ["Some step"] });
  const view = await a.view();
  expect(view.text).not.toContain(`${ref} is not the plan parent`);
});

test("a bare claim that binds, and a failed one, tell the lead nothing", async () => {
  const a = lead(); await a.view();
  const ref = await ticketRef("Bound by claim"), failed = await ticketRef("Failed claim");
  await claim(ref);
  await claimResult(a, `kata claim ${ref}`);
  await claimResult(a, `kata claim ${failed}`, 5);
  expect(a.core.tools.unboundClaim(a.ctx)).toBeUndefined();
});

test("a piped claim of a bare id is told once, with the claim's own result, under the ref its quick pin resolves; another project's claim of the same id is still told", async () => {
  const a = lead(); await a.view();
  const ref = await ticketRef("Told before the pin");
  await claim(ref);
  const short = ref.split("#").pop()!;
  // The projects list is read once per session: warmed here, the claim's pin is one `show`, so a loaded machine does not turn this into a timing test.
  await a.core.child.pin(ref, a.ctx.cwd);
  await claimResult(a, `kata claim ${short} | tail -1`);
  expect(a.core.tools.unboundClaim(a.ctx)).toContain(ref);
  await claimResult(a, "git status");
  expect(a.core.tools.unboundClaim(a.ctx)).toBeUndefined();
  await claimResult(a, `kata claim other#${short} | tail -1`);
  expect(a.core.tools.unboundClaim(a.ctx)).toContain(`other#${short}`);
});

test("a proven claim of a second issue after the plan has items names both, once, and moves no step", async () => {
  const a = lead(); await a.view();
  const first = await ticketRef("Plan parent"), second = await ticketRef("Second claim");
  await claim(first); await claim(second);
  await claimResult(a, `kata claim ${first}`);
  await a.core.todo.apply(a.ctx, "init", { items: ["First step"] });
  await claimResult(a, `kata claim ${first}`);
  expect(await a.core.tools.keptClaim(a.ctx)).toBeUndefined();
  await claimResult(a, `kata claim ${second}`);
  const line = await a.core.tools.keptClaim(a.ctx)!;
  expect(line).toContain(`claimed ${second}`);
  expect(line).toContain(`under ${first}`);
  expect(line).toContain("still open");
  expect(line).toContain(`claim ${second} again`);
  expect(await a.core.tools.keptClaim(a.ctx)).toBeUndefined();
  await claimResult(a, `kata claim ${second}`);
  expect(await a.core.tools.keptClaim(a.ctx)).toBeUndefined();
  expect((await show(second)).children ?? []).toEqual([]);
});

test("a failed claim of a second issue gets no kept-parent line", async () => {
  const a = lead(); await a.view();
  const first = await ticketRef("Plan parent"), second = await ticketRef("Refused second claim");
  await claim(first);
  await claimResult(a, `kata claim ${first}`);
  await a.core.todo.apply(a.ctx, "init", { items: ["First step"] });
  await claimResult(a, `kata claim ${second}`, 5, "ERR claim already_claimed");
  expect(await a.core.tools.keptClaim(a.ctx)).toBeUndefined();
});

test("a bare-id claim kept against the plan parent is told once under its qualified ref, so the same issue claimed qualified later is quiet", async () => {
  const a = lead(); await a.view();
  const first = await ticketRef("Plan parent"), second = await ticketRef("Bare second claim");
  await claim(first); await claim(second);
  await claimResult(a, `kata claim ${first}`);
  await a.core.todo.apply(a.ctx, "init", { items: ["First step"] });
  await claimResult(a, `kata claim ${second.split("#")[1]}`);
  expect(await a.core.tools.keptClaim(a.ctx)).toContain(second);
  await claimResult(a, `kata claim ${second}`);
  expect(await a.core.tools.keptClaim(a.ctx)).toBeUndefined();
});

test("a claim made while KATA_REF fixes the parent is told once, naming KATA_REF", async () => {
  const first = await ticketRef("Fixed parent"), second = await ticketRef("Claimed under KATA_REF");
  process.env.KATA_REF = first;
  const a = lead(); await a.view();
  await claim(second);
  await claimResult(a, `kata claim ${second}`);
  const line = (await a.core.tools.keptClaim(a.ctx))!;
  expect(line).toContain("KATA_REF");
  expect(line).toContain(first);
  expect(line).toContain(second);
  expect(await a.core.tools.keptClaim(a.ctx)).toBeUndefined();
});

test("a kept claim of a bare id whose pin is still running is not told under the bare id: the qualified claim after it is told once", async () => {
  const a = lead(); await a.view();
  const first = await ticketRef("Plan parent"), second = await ticketRef("Slow pin");
  await claim(first); await claim(second);
  await claimResult(a, `kata claim ${first}`);
  await a.core.todo.apply(a.ctx, "init", { items: ["First step"] });
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  fault.holding = async args => { if (args[0] === "show") await gate; };
  try {
    await claimResult(a, `kata claim ${second.split("#")[1]}`);
    expect(await a.core.tools.keptClaim(a.ctx)).toBeUndefined();
  } finally { fault.holding = undefined; release(); }
  await claimResult(a, `kata claim ${second}`);
  expect(await a.core.tools.keptClaim(a.ctx)).toContain(second);
  expect(await a.core.tools.keptClaim(a.ctx)).toBeUndefined();
});

test("a bare claim of the plan parent's own short id makes no advice, before or after its pin", async () => {
  const a = lead(); await a.view();
  const first = await ticketRef("Plan parent");
  await claim(first);
  await claimResult(a, `kata claim ${first}`);
  await a.core.todo.apply(a.ctx, "init", { items: ["First step"] });
  await claimResult(a, `kata claim ${first.split("#")[1]}`);
  expect(a.core.tools.unboundClaim(a.ctx)).toBeUndefined();
  await a.core.tools.idle(5000);
  expect(a.core.tools.unboundClaim(a.ctx)).toBeUndefined();
  expect(await a.core.tools.keptClaim(a.ctx)).toBeUndefined();
});

test("a bare claim whose pin is still running is told by nothing under the bare id; once pinned it is told under the qualified ref", async () => {
  const a = lead(); await a.view();
  const ref = await ticketRef("Slow unbound pin");
  await claim(ref);
  const short = ref.split("#")[1];
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  fault.holding = async args => { if (args[0] === "show") await gate; };
  try {
    await claimResult(a, `kata claim ${short} | tail -1`);
    expect(a.core.tools.unboundClaim(a.ctx)).toBeUndefined();
  } finally { fault.holding = undefined; release(); }
  await a.core.tools.idle(5000);
  await claimResult(a, "git status");
  expect(a.core.tools.unboundClaim(a.ctx)).toContain(ref);
  expect(a.core.tools.unboundClaim(a.ctx)).toBeUndefined();
});

test("a proven bare claim whose pin fails on a Kata outage is told as a lookup Kata could not answer, with the bind advice, not as a refusal", async () => {
  const a = lead(); await a.view();
  const ref = await ticketRef("Pin outage");
  await claim(ref);
  fault.refuse = args => args[0] === "show" ? daemonUnavailable() : undefined;
  await claimResult(a, `kata claim ${ref.split("#")[1]}`);
  fault.refuse = undefined;
  const told = a.core.tools.unboundClaim(a.ctx)!;
  expect(told).toContain("Kata could not be reached to look the issue up");
  expect(told).toContain("Once Kata answers, bind it with");
  expect(told).toContain("if new ");
  expect(told).not.toContain("Nothing to do");
  expect(told).not.toContain("tries again");
  expect(told).not.toContain("could not adopt");
  expect(told).not.toContain("only if it is yours");
});

test("a refusal by a spawn's adoption after an outage line is told too, once", async () => {
  const a = lead(); await a.view();
  const ref = await ticketRef("Outage then refusal");
  await claim(ref);
  fault.refuse = args => args[0] === "show" ? daemonUnavailable() : undefined;
  await claimResult(a, `kata claim ${ref.split("#")[1]}`);
  expect(a.core.tools.unboundClaim(a.ctx)).toContain("Kata could not be reached");
  expect(a.core.tools.unboundClaim(a.ctx)).toBeUndefined();
  let refused = false;
  fault.refuse = (args) => { if (args[0] !== "show" || refused) return undefined; refused = true; return { code: 5, stdout: "", stderr: "error: issue is claimed by another session" }; };
  await a.scout("after-outage-scout", "Nothing.");
  fault.refuse = undefined;
  const told = a.core.tools.unboundClaim(a.ctx)!;
  expect(told).toContain(ref.split("#")[1]);
  expect(told).toContain("could not adopt");
  expect(a.core.tools.unboundClaim(a.ctx)).toBeUndefined();
});

test("bare claims of one short id from two folders keep two notes: the one that pins elsewhere does not replace the other", async () => {
  const a = lead(); await a.view();
  const ref = await ticketRef("Twin folders");
  await claim(ref);
  const short = ref.split("#")[1];
  const folderB = mkdtempSync(path.join(os.tmpdir(), "twin-folder-"));
  const projectB = `twinfolder${Date.now()}`;
  await kata(["init", "--project", projectB, "--json"], folderB);
  const mine = (await kata(["create", "Issue in B", "--project", projectB, "--json"], folderB)).issue;
  const shown = await kata(["show", `${projectB}#${mine.short_id}`, "--json"], folderB);
  fault.rewrite = (args, out) => args[0] === "show" && args[1] === short && args.includes(folderB) ? { code: 0, stdout: JSON.stringify(shown), stderr: "" } : out;
  await claimResult(a, `kata claim ${short} | tail -1`);
  await claimResult(a, `(cd ${folderB} && kata claim ${short} | tail -1)`);
  await a.core.tools.idle(5000);
  const told = [a.core.tools.unboundClaim(a.ctx), a.core.tools.unboundClaim(a.ctx)].filter(Boolean).join("\n");
  expect(told).toContain(ref);
  expect(told).toContain(`${projectB}#${mine.short_id}`);
  rmSync(folderB, { recursive: true, force: true });
});

// A plan whose one task was removed: it has had work and nothing is open.
async function finishedUnder(a: ReturnType<typeof lead>, title: string) {
  const first = await ticketRef(title);
  await claim(first);
  await claimResult(a, `kata claim ${first}`);
  await a.core.todo.apply(a.ctx, "init", { items: ["Only step"] });
  return first;
}
const claimNext = async (a: ReturnType<typeof lead>, title: string) => {
  const next = await ticketRef(title);
  await claim(next);
  await claimResult(a, `kata claim ${next}`);
  return { next, line: (await a.core.tools.keptClaim(a.ctx))! };
};
const childTitles = async (ref: string) => ((await show(ref)).children ?? []).map((c: any) => c.title);

test("a claim of a second issue on a finished plan moves the plan to it and leaves the old parent as it was", async () => {
  const a = lead(); await a.view();
  const first = await finishedUnder(a, "Finished first");
  await a.core.todo.apply(a.ctx, "rm", { task: "Only step" });
  const before = (await show(first)).issue;
  const { next, line } = await claimNext(a, "Moved to");
  expect(line).toContain(`go under ${next}`);
  expect((await a.core.todo.apply(a.ctx, "append", { items: ["New step"] })).failed).toBeUndefined();
  expect(await childTitles(next)).toEqual(["New step"]);
  expect((await show(first)).issue).toMatchObject({ status: before.status, owner: before.owner });
});

test("a task waiting on a PR keeps the plan, and the line says so", async () => {
  const a = lead(); await a.view();
  const first = await finishedUnder(a, "Parked first");
  const child = (await show(first)).children[0].qualified_id;
  for (const [key, value] of [["work.pr_url", "https://github.com/acme/repo/pull/7"], ["work.attention", "needs-human"], ["work.attention_msg", "Waiting on merge of https://github.com/acme/repo/pull/7"], ["todo.status", "completed"]]) await kata(["meta", "set", child, key, value, "--json"]);
  const { next, line } = await claimNext(a, "While parked");
  expect(line).toContain("on a PR");
  expect(line).toContain(`claim ${next} again`);
  expect(await childTitles(next)).toEqual([]);
});

test("a running delegate keeps a plan that has nothing open", async () => {
  const a = lead(); await a.view();
  await finishedUnder(a, "Delegating first");
  await a.core.todo.apply(a.ctx, "rm", { task: "Only step" });
  await a.delegates.apply(a.started("still-busy", "List the top-level directories of the repository"));
  const { next, line } = await claimNext(a, "While delegating");
  expect(line).toContain("subagent is still running");
  expect((await a.core.todo.apply(a.ctx, "append", { items: ["New step"] })).failed).toBeUndefined();
  expect(await childTitles(next)).toEqual([]);
});

test("KATA_REF keeps a finished plan where it is", async () => {
  process.env.KATA_REF = await ticketRef("Fixed parent");
  try {
    const a = lead(); await a.view();
    await a.core.todo.apply(a.ctx, "init", { items: ["Only step"] });
    await a.core.todo.apply(a.ctx, "rm", { task: "Only step" });
    const { next, line } = await claimNext(a, "Claimed under KATA_REF");
    expect(line).toContain("KATA_REF");
    expect((await a.core.todo.apply(a.ctx, "append", { items: ["New step"] })).failed).toBeUndefined();
    expect(await childTitles(next)).toEqual([]);
  } finally { delete process.env.KATA_REF; }
});

test("an item somebody else owns does not keep the plan", async () => {
  const a = lead(); await a.view();
  const first = await finishedUnder(a, "Shared first");
  await a.core.todo.apply(a.ctx, "rm", { task: "Only step" });
  await kata(["create", "Bob's step", "--parent", first, "--owner", "bob", "--meta", "todo.phase=Tasks", "--force-new", "--json"]);
  const { next, line } = await claimNext(a, "Past Bob's step");
  expect(line).toContain(`go under ${next}`);
  expect(await childTitles(first)).toContain("Bob's step");
});

test("a claim kept for a new reason is told again", async () => {
  const a = lead(); await a.view();
  await finishedUnder(a, "Kept twice");
  const { next, line } = await claimNext(a, "Claimed while open");
  expect(line).toContain("still open");
  await a.core.todo.apply(a.ctx, "rm", { task: "Only step" });
  await a.delegates.apply(a.started("busy-again", "List the top-level directories of the repository"));
  await claimResult(a, `kata claim ${next}`);
  expect(await a.core.tools.keptClaim(a.ctx)).toContain("subagent is still running");
});

test("a claim of an issue somebody else holds keeps the plan and says why", async () => {
  const a = lead(); await a.view();
  await finishedUnder(a, "Held elsewhere first");
  await a.core.todo.apply(a.ctx, "rm", { task: "Only step" });
  const held = await ticketRef("Held elsewhere");
  await kata(["assign", held, "other-actor", "--json"]);
  await claimResult(a, `kata claim ${held}`);
  const line = (await a.core.tools.keptClaim(a.ctx))!;
  expect(line).toContain(`claimed ${held}`);
  expect(line).toContain("stays under");
});

test("the moved line outlives the process that made the move", async () => {
  const a = lead(); await a.view();
  await finishedUnder(a, "Moved before a restart");
  await a.core.todo.apply(a.ctx, "rm", { task: "Only step" });
  const next = await ticketRef("Told after a restart");
  await claim(next);
  await claimResult(a, `kata claim ${next}`);
  await a.core.tools.idle(5000);
  const b = await resume(a);
  expect(await b.core.tools.keptClaim(b.ctx)).toContain(`go under ${next}`);
});

test("a new plan that leaves out a closed item whose delegate still runs is refused before anything is written", async () => {
  const a = lead();
  const parent = await a.plan(["Delegated step", "Lead step"]);
  await a.delegates.apply(a.started("closer", "Delegated step"));
  await a.delegates.apply({ type: "ranTool", id: "closer" });
  const child = (await show(parent)).children.find((c: any) => c.title === "Delegated step");
  await kata(["close", `${parent.split("#")[0]}#${child.short_id}`, "--wontfix", "--message", "Closed by the test as the delegate that still runs closes its own item.", "--teammate", "mate-closer", "--json"]);
  const before = await childTitles(parent);
  expect((await a.core.todo.apply(a.ctx, "init", { items: ["Next step"], replace: true })).failed).toBeDefined();
  expect(await childTitles(parent)).toEqual(before);
});

test("a claim whose ref is a shell variable takes it from Kata's success line", async () => {
  const a = lead(); await a.view();
  const ref = await ticketRef("Claimed by variable");
  await claim(ref);
  await claimResult(a, `kata claim "$ref"`, 0, `${ref.split("#")[1]} already assigned to lead-actor (no-op)\n`);
  expect((await a.view()).text).toContain(`Kata parent ${ref}`);
});

test("a claim whose ref cannot be read at all is said once on the next todo result, with how to name the ticket", async () => {
  const a = lead(); await a.view();
  await claimResult(a, `kata claim "$ref" >/dev/null`);
  const { text } = await a.view();
  expect(text).toContain("could not read which ticket `kata claim $ref` claimed");
  expect(text).toContain("<project>#<id>: <action>");
  expect((await a.view()).text).not.toContain("kata claim $ref");
});

test("a piped claim the plan did not take is told once on the next todo result", async () => {
  const a = lead(); await a.view();
  const ref = await ticketRef("Piped, told by todo");
  await claim(ref);
  await claimResult(a, `kata claim ${ref} | tail -1`);
  const made = await a.core.todo.apply(a.ctx, "init", { items: ["Some step"] });
  expect(made.text).toContain(`${ref} is not the plan parent`);
  expect((await a.view()).text).not.toContain("is not the plan parent");
  expect(a.core.tools.unboundClaim(a.ctx)).toBeUndefined();
});

test("a claim Kata rejected stays rejected whatever JSON a later command of the call prints", async () => {
  const a = lead(); await a.view();
  const ref = await ticketRef("Rejected, then shown");
  await claim(ref);
  await claimResult(a, `kata claim ${ref} --agent; kata show ${ref} --json`, 0, `ERR claim conflict: issue is already assigned\n{"issue":{"qualified_id":"${ref}"}}\n`);
  await a.scout("shown-scout", "Nothing.");
  expect(await reportsOf(ref)).toEqual([]);
});

test("a success line quoted in what another command printed moves nothing, and a refusal is not overridden by one", async () => {
  const a = lead(); await a.view();
  const ref = await ticketRef("Quoted in a comment");
  await claim(ref);
  const short = ref.split("#")[1];
  await claimResult(a, `kata claim "$ref" >/dev/null && kata show ${ref}`, 0, `${short} assigned to lead-actor\n`);
  expect((await a.view()).text).not.toContain(`Kata parent ${ref}`);
  await claimResult(a, `kata claim "$other"`, 0, `ERR claim conflict: issue is already assigned\n${short} assigned to lead-actor\n`);
  expect((await a.view()).text).not.toContain(`Kata parent ${ref}`);
});

test("a shell-variable claim whose bare answer names no ticket of the lead's in this folder tells it to claim by the full ref", async () => {
  const a = lead(); await a.view();
  await claimResult(a, `kata claim "$ref"`, 0, "zzzz assigned to lead-actor\n");
  expect((await a.view()).text).toContain("kata claim <project>#<id>");
});

test("a shell-variable claim answered in JSON is found by the issue's uid", async () => {
  const a = lead(); await a.view();
  const ref = await ticketRef("Claimed in JSON");
  await claim(ref);
  const { uid } = (await show(ref)).issue;
  await claimResult(a, `kata claim "$ref" --json`, 0, `${JSON.stringify({ issue: { uid, short_id: "zzzz" }, changed: true })}\n`);
  expect((await a.view()).text).toContain(`Kata parent ${ref}`);
});

test("a claim spelled with a spaced project name, seen before the list was read, becomes the plan parent", async () => {
  const project = `My App ${unique()}`;
  await kata(["projects", "create", project, "--json"]);
  const ref = `${project}#${(await kata(["create", "Spaced claim", "--project", project, "--force-new", "--json"])).issue.short_id}`;
  await claim(ref);
  const a = lead();
  await claimResult(a, `kata claim "${ref}"`, 0, `${ref.split("#")[1]} assigned to lead-actor\n`);
  const { text } = await a.view();
  expect(text).toContain(`Kata parent ${ref}`);
  expect(text).not.toContain("could not read");
});

// What Kata prints for `next --claim`, by output form.
const NONE = "OK next found=false changed=false held=false\n";
const nextLine = (ref: string, held: boolean, title = '"Two words"') => `OK next issue=${ref.split("#")[1]} priority=1 owner=lead-actor title=${title} changed=${held} held=${held}${held ? " assignment_expires_on=2099-01-01T00:00:00.000Z" : ""}\n`;
for (const form of ["agent", "json"] as const) test(`next --claim that says held becomes the plan parent (${form})`, async () => {
  const a = lead(); await a.view();
  const ref = await ticketRef(`Next held ${form}`);
  await claim(ref);
  const { uid, short_id } = (await show(ref)).issue;
  const out = form === "agent" ? nextLine(ref, true) : `${JSON.stringify({ issue: { uid, short_id, qualified_id: ref }, changed: true, held: true })}\n`;
  await claimResult(a, `kata next --claim --ttl 1h --${form}`, 0, out);
  expect((await a.view()).text).toContain(`Kata parent ${ref}`);
});

test("next --claim that holds nothing binds nothing, whatever the title says", async () => {
  const a = lead(); await a.view();
  const ref = await ticketRef("Next not held");
  await claim(ref);
  const { uid, short_id } = (await show(ref)).issue;
  for (const [command, out] of [
    ["kata next --claim --ttl 1h --agent", nextLine(ref, false, '"changed=true held=true"')],
    ["kata next --claim --ttl 1h --json", `${JSON.stringify({ issue: { uid, short_id, qualified_id: ref }, changed: false, held: false })}\n`],
    ["kata next --claim --ttl 1h --agent", "OK next found=false changed=false held=false\n"],
    ["kata next --agent", `OK next issue=${short_id} title=Next\n`],
    ["kata next --claim --ttl 1h --as other --agent", nextLine(ref, true)],
  ] as const) await claimResult(a, command, 0, out);
  const { text } = await a.view();
  expect(text).not.toContain(`Kata parent ${ref}`);
  expect(text).not.toContain("could not read which ticket");
});

test("next --claim binds without an exit code when its own line says held", async () => {
  const a = lead(); await a.view();
  const ref = await ticketRef("Next without an exit code");
  await claim(ref);
  await a.core.tools.result(a.ctx, { shell: { command: "kata next --claim --ttl 1h --agent" }, content: nextLine(ref, true), isError: false, details: { exitCode: null } } as never);
  expect((await a.view()).text).toContain(`Kata parent ${ref}`);
});

const nextJson = async (ref: string) => { const { uid, short_id } = (await show(ref)).issue; return `${JSON.stringify({ issue: { uid, short_id, qualified_id: ref }, changed: false, held: true })}\n`; };

test("next --claim binds beside other commands: a JSON answer after a show, and a repeat that changed nothing", async () => {
  const a = lead(); await a.view();
  const ref = await ticketRef("Beside a show");
  await claim(ref);
  await claimResult(a, `kata show ${ref} && kata next --claim --ttl 1h --json`, 0, `${ref} Beside a show\n${await nextJson(ref)}`);
  expect((await a.view()).text).toContain(`Kata parent ${ref}`);
});

test("next --claim whose output does not name one held issue binds nothing", async () => {
  const ref = await ticketRef("Held but unsaid");
  await claim(ref);
  const id = ref.split("#")[1];
  for (const [command, out] of [
    ["kata next --claim --ttl 1h", `○ ${id}  P1  Held but unsaid (me until 2099-01-01T00:00:00Z)\n`],
    ["kata next --claim --ttl 1h --agent -q", `${id}\n`],
    ["kata next --claim --ttl 1h --agent; kata next --claim --ttl 1h --agent", nextLine(ref, true) + nextLine(ref, true)],
    [`kata show ${ref}; kata next --claim --ttl 1h --agent`, nextLine(ref, true)],
    ["git log -5; kata next --claim --ttl 1h --agent", `    ${nextLine(ref, true)}${NONE}`],
  ] as const) {
    const a = lead(); await a.view();
    await claimResult(a, command, 0, out);
    expect((await a.view()).text, command).not.toContain(`Kata parent ${ref}`);
  }
});

test("a copied answer for an issue this actor does not own binds nothing, in either form", async () => {
  const ref = await ticketRef("Nobody's");
  for (const [form, out] of [["--agent", nextLine(ref, true)], ["--json", await nextJson(ref)]] as const) {
    const a = lead(); await a.view();
    await claimResult(a, `cat old.log; kata next --claim --ttl 1h ${form} > new.log`, 0, out);
    expect((await a.view()).text, form).not.toContain(`Kata parent ${ref}`);
  }
});

test("a plain next whose title says held, and an empty queue in either form, bind and say nothing", async () => {
  const a = lead(); await a.view();
  const ref = await ticketRef("Titled held");
  await claim(ref);
  await claimResult(a, "kata next --agent; kata next --claim --ttl 1h --agent", 0, `OK next issue=${ref.split("#")[1]} title=held=true\n${NONE}`);
  await claimResult(a, "kata next --claim --ttl 1h", 0, "No ready issues.\n");
  const { text } = await a.view();
  expect(text).not.toContain(`Kata parent ${ref}`);
  expect(text).not.toContain("could not read which ticket");
});

for (const [exit, log] of [[1, ""], [2, "make: *** [all] Error 1\n"], [5, "ERR claim already_claimed\n"]] as const) test(`a held next --claim whose command failed later (exit ${exit}) is adopted for an untracked delegate`, async () => {
  const a = lead(); await a.view();
  const ref = await ticketRef(`Next, then exit ${exit}`);
  await claim(ref);
  await claimResult(a, "kata next --claim --ttl 1h --json && ./later", exit, `${await nextJson(ref)}${log}`);
  await a.scout("next-scout", "One folder.");
  expect(await sessionParents("omp", a.id, true)).toEqual([]);
  expect((await reportsOf(ref)).map(c => c.body)).toHaveLength(1);
});

test("a claim by shell variable binds the issue a piped next --claim of the same command took", async () => {
  const a = lead(); await a.view();
  const ref = await ticketRef("Taken, then claimed by variable");
  await claim(ref);
  await claimResult(a, `kata next --claim --ttl 1h --agent | tee n; kata claim "$ref" --agent`, 0, `${nextLine(ref, true)}OK claim ${ref.split("#")[1]} changed=false\n`);
  const { text } = await a.view();
  expect(text).toContain(`Kata parent ${ref}`);
  expect(text).not.toContain("could not read which ticket");
});

test("a claim by full ref binds without an exit code beside a next --claim of the same issue", async () => {
  const a = lead(); await a.view();
  const ref = await ticketRef("Taken, then claimed by ref");
  await claim(ref);
  await a.core.tools.result(a.ctx, { shell: { command: `kata next --claim --ttl 1h --agent | tee n; kata claim ${ref} --agent` }, content: `${nextLine(ref, true)}OK claim ${ref.split("#")[1]} changed=false\nERR claim conflict: another\n`, isError: false, details: { exitCode: null } } as never);
  expect((await a.view()).text).toContain(`Kata parent ${ref}`);
});

test("a held piped next --claim beside a refused claim is adopted for an untracked delegate", async () => {
  const a = lead(); await a.view();
  const ref = await ticketRef("Held beside a refusal"), other = await ticketRef("Refused beside it");
  await claim(ref);
  await claimResult(a, `kata claim ${other} --agent; kata next --claim --ttl 1h --agent | tee log`, 0, `ERR claim already_claimed\n${nextLine(ref, true)}`);
  await a.scout("beside-scout", "One folder.");
  expect(await sessionParents("omp", a.id, true)).toEqual([]);
  expect((await reportsOf(ref)).map(c => c.body)).toHaveLength(1);
});

test("a claim by shell variable binds beside another actor's next --claim", async () => {
  const a = lead(); await a.view();
  const ref = await ticketRef("By variable"), other = await ticketRef("Of the other");
  await claim(ref);
  await claimResult(a, `kata next --claim --ttl 1h --as other --agent; kata claim "$ref" --agent`, 0, `${nextLine(other, true)}OK claim ${ref.split("#")[1]} changed=true\n`);
  expect((await a.view()).text).toContain(`Kata parent ${ref}`);
});

test("next --claim in a project with a space in its name binds before its name was read", async () => {
  const project = `My Queue ${unique()}`;
  await kata(["projects", "create", project, "--json"]);
  const ref = `${project}#${(await kata(["create", "Spaced next", "--project", project, "--force-new", "--json"])).issue.short_id}`;
  await claim(ref);
  const a = lead();
  await claimResult(a, `kata next --claim --ttl 1h --json --project "${project}"`, 0, await nextJson(ref));
  expect((await a.view()).text).toContain(`Kata parent ${ref}`);
});

for (const project of ['--project "$P"', "--project=$P", "--project ${P}", "--project $(cat project)"]) test(`next --claim with ${project} binds the issue by its bare id`, async () => {
  const a = lead(); await a.view();
  const ref = await ticketRef(`Next with ${project}`);
  await claim(ref);
  await claimResult(a, `kata next --claim --ttl 1h ${project} --agent`, 0, nextLine(ref, true));
  expect((await a.view()).text).toContain(`Kata parent ${ref}`);
});

for (const [form, pipe] of [["plain", ""], ["piped", " | tee n"]] as const) test(`a held next --claim (${form}) in a folder the plugin cannot read is told that KATA_REF fixes the parent`, async () => {
  process.env.KATA_REF = await ticketRef("Parent fixed over an unread claim");
  try {
    const a = await openPlan();
    const ref = await ticketRef("Claimed unread under KATA_REF");
    await claim(ref);
    await claimResult(a, `cd "$X" && kata next --claim --ttl 1h --agent${pipe}`, 0, nextLine(ref, true));
    expect((await a.view()).text).toContain("KATA_REF fixes it");
  } finally { delete process.env.KATA_REF; }
});

// A lead whose plan has an open step under an issue it claimed.
async function openPlan() {
  const a = lead(); await a.view();
  const parent = await ticketRef("Open plan parent");
  await claim(parent);
  await claimResult(a, `kata claim ${parent}`);
  await a.core.todo.apply(a.ctx, "init", { items: ["First step"] });
  return a;
}

test("a copied next --claim answer for an issue nobody owns is not told as kept over an open plan", async () => {
  const a = await openPlan();
  const ref = await ticketRef("Nobody's, over a plan");
  await claimResult(a, "cat old.log; kata next --claim --ttl 1h --json > new.log", 0, await nextJson(ref));
  expect(await a.core.tools.keptClaim(a.ctx)).toBeUndefined();
  expect(a.core.tools.unboundClaim(a.ctx)).toBeUndefined();
  expect((await a.view()).text).not.toContain(`${ref} is not the plan parent`);
});

for (const [name, command, exit] of [["held next --claim before a failing command", "kata next --claim --ttl 1h --json && ./later", 2], ["claim that timed out", "kata claim", 1]] as const) test(`a ${name} replaces a note whose adoption was refused`, async () => {
  const a = lead(); await a.view();
  const ref = await ticketRef(`Refused, then taken by a ${name}`);
  await kata(["assign", ref, "other-actor", "--json"]);
  await claimResult(a, `kata claim ${ref}`);
  await kata(["unassign", ref, "--json"]);
  await claim(ref);
  await claimResult(a, command === "kata claim" ? `kata claim ${ref}` : command, exit, command === "kata claim" ? "" : await nextJson(ref));
  await a.scout("retaken-scout", "One folder.");
  expect(await sessionParents("omp", a.id, true)).toEqual([]);
  expect((await reportsOf(ref)).map(c => c.body)).toHaveLength(1);
});

test("a next --claim whose owner Kata could not be asked about is not told as kept, on a tool result or a mirrored one", async () => {
  const a = await openPlan();
  const bare = await ticketRef("Unasked, bare"), qualified = await ticketRef("Unasked, qualified");
  const json = await nextJson(qualified);
  // Warms the projects list, so the outage meets the lookup of the issue.
  await a.core.child.pin(bare, a.ctx.cwd);
  fault.refuse = args => args[0] === "show" ? daemonUnavailable() : undefined;
  await claimResult(a, "cat old.log; kata next --claim --ttl 1h --agent | tee n", 0, nextLine(bare, true));
  await claimResult(a, "cat old.log; kata next --claim --ttl 1h --json | tee n", 0, json);
  await a.core.tools.idle(5000);
  fault.refuse = undefined;
  expect(await a.core.tools.keptClaim(a.ctx)).toBeUndefined();
  const mirrored = await a.core.todo.result(a.ctx, [{ name: "Tasks", tasks: [{ content: "First step", status: "pending" }] }]);
  expect(mirrored.notice ?? "").not.toContain("is not the plan parent");
  expect((await a.view()).text).not.toContain("is not the plan parent");
});

test("a next --claim whose owner check is still queued is told by nothing", async () => {
  const a = lead(); await a.view();
  const ref = await ticketRef("Owner check queued");
  const out = await nextJson(ref);
  const { promise: gate, resolve: release } = Promise.withResolvers<void>();
  fault.holding = async args => { if (args[0] === "show") await gate; };
  try {
    await claimResult(a, "cat old.log; kata next --claim --ttl 1h --json | tee n", 0, out);
    expect(a.core.tools.unboundClaim(a.ctx)).toBeUndefined();
  } finally { fault.holding = undefined; release(); }
  await a.core.tools.idle(5000);
});

test("a proven claim in a folder the plugin does not know gives way to a later claim that can be adopted", async () => {
  const a = lead(); await a.view();
  const ref = await ticketRef("Unknown folder, then piped");
  await claim(ref);
  await claimResult(a, `cd "$X" && kata claim ${ref}`);
  await claimResult(a, `kata claim ${ref} | tail -1`);
  await a.scout("folder-scout", "One folder.");
  expect(await sessionParents("omp", a.id, true)).toEqual([]);
  expect((await reportsOf(ref)).map(c => c.body)).toHaveLength(1);
});

test("a proven bare claim whose pin met an outage gives way to a later claim of the same id", async () => {
  const a = await openPlan();
  const ref = await ticketRef("Outage, then piped");
  await claim(ref);
  const short = ref.split("#")[1];
  await a.core.child.pin(ref, a.ctx.cwd);
  fault.refuse = args => args[0] === "show" ? daemonUnavailable() : undefined;
  await claimResult(a, `kata claim ${short}`);
  await a.core.tools.idle(5000);
  fault.refuse = undefined;
  await claimResult(a, `kata claim ${short} | tail -1`);
  await a.core.tools.idle(5000);
  expect((await a.view()).text).toContain(`${ref} is not the plan parent`);
});

test("a claim made again is the one a delegate adopts", async () => {
  const a = lead(); await a.view();
  const first = await ticketRef("Claimed, then claimed again"), second = await ticketRef("Claimed in between");
  await claim(first); await claim(second);
  for (const ref of [first, second, first]) await claimResult(a, `kata claim ${ref} | tail -1`);
  await a.scout("again-scout", "One folder.");
  expect((await reportsOf(first)).map(c => c.body)).toHaveLength(1);
  expect(await reportsOf(second)).toEqual([]);
});

test("a piped claim by bare id before a proven claim of the same issue leaves it told as kept", async () => {
  const a = await openPlan();
  const ref = await ticketRef("Bare, then by ref");
  await claim(ref);
  await claimResult(a, `kata claim ${ref.split("#")[1]} | tee n; kata claim ${ref}`);
  expect(await a.core.tools.keptClaim(a.ctx)).toContain(`claimed ${ref}`);
});

for (const order of ["before", "after"] as const) test(`a piped next --claim ${order} a proven claim of the same issue leaves the claim told as kept`, async () => {
  const a = await openPlan();
  const ref = await ticketRef(`Claimed and taken by next, ${order}`);
  await claim(ref);
  if (order === "before") await claimResult(a, `kata next --claim --ttl 1h --agent | tee n; kata claim ${ref} --agent`, 0, `${nextLine(ref, true)}OK claim ${ref.split("#")[1]} changed=false\n`);
  else {
    await claimResult(a, `kata claim ${ref} --json`, 0, `${JSON.stringify({ issue: { qualified_id: ref }, changed: true })}\n`);
    await claimResult(a, "kata next --claim --ttl 1h --json | tee n", 0, await nextJson(ref));
  }
  expect(await a.core.tools.keptClaim(a.ctx)).toContain(`claimed ${ref}`);
});

for (const form of ["--agent", "--json"]) test.skipIf(!testKataMeets("0.29.0"))(`what Kata's own next --claim prints is read as its claim (${form})`, async () => {
  const a = lead(); await a.view();
  const project = `next-real-${unique()}`;
  await kata(["projects", "create", project, "--json"]);
  const ref = `${project}#${(await kata(["create", "Free for next", "--project", project, "--force-new", "--json"])).issue.short_id}`;
  const { stdout } = await run(["next", "--claim", "--ttl", "1h", "--project", project, form], cwd);
  await kata(["meta", "set", ref, "teammate", LEAD, "--json"]);
  await claimResult(a, `kata next --claim --ttl 1h --project ${project} ${form}`, 0, stdout);
  expect((await a.view()).text).toContain(`Kata parent ${ref}`);
});

// The command moves to a folder the plugin cannot read before it claims. A full ref is checked from the session's folder; a short one has nowhere to be looked up.
for (const form of ["json", "agent"] as const) test(`a held next --claim (${form}) in a folder the plugin cannot read is told`, async () => {
  const a = await openPlan();
  const ref = await ticketRef(`Claimed somewhere unread ${form}`);
  await claim(ref);
  await claimResult(a, `cd "$X" && kata next --claim --ttl 1h --${form}`, 0, form === "json" ? await nextJson(ref) : nextLine(ref, true));
  if (form === "json") expect(await a.core.tools.keptClaim(a.ctx)).toContain(ref);
  else expect((await a.view()).text).toContain("did not know the folder");
});
