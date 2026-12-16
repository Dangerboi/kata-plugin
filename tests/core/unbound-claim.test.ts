import { expect, test } from "bun:test";
import { delegatesFixture } from "./delegates-fixture";
import { expectRejection } from "../support/kata-fixture";
import { testKataMeets } from "../support/kata-version";

// A shell claim the plugin does not read as binding: a delegate adopts the issue instead of opening a parent, and the lead is told it did not bind.
const { kata, env, show, sessionParents, lead, LEAD, ticketRef, reportsOf } = delegatesFixture();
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

// A ticket assigned on Kata's page: another name owns it, so a spawn naming it is refused with the way to claim it.
const pageAssigned = async (title: string) => { const ref = await ticketRef(title); await kata(["claim", ref, "--as", "someone-else", "--json"]); return ref; };
const spawnNaming = (a: ReturnType<typeof lead>, ref: string) => a.delegates.check([`Work ${ref}`], undefined, undefined);

test("a lead with a teammate that claims a ticket it was told to claim, then sets its teammate, gets no plan parent and no not-the-parent notice, and the spawn is delegated", async () => {
  const a = lead(); await a.view();
  const ref = await pageAssigned("Handed over with a teammate");
  if (testKataMeets("0.27.0")) await expectRejection(spawnNaming(a, ref), /kata claim/);
  else return;
  await kata(["claim", ref, "--force", "--json"]);
  await claimResult(a, `kata claim ${ref}`);
  await kata(["meta", "set", ref, "teammate", LEAD, "--json"]);
  expect(a.core.tools.unboundClaim(a.ctx)).toBeUndefined();
  expect(await sessionParents("omp", a.id, true)).toEqual([]);
  expect((await a.view()).text).not.toContain(`Kata parent ${ref}`);
  expect(await spawnNaming(a, ref)).toMatchObject([{ ref, ticket: true }]);
});

test("a lead without a teammate that claims a ticket it was told to claim gets no plan parent, and the spawn is delegated", async () => {
  if (!testKataMeets("0.27.0")) return;
  const saved = process.env.KATA_TEAMMATE;
  delete process.env.KATA_TEAMMATE; delete env.KATA_TEAMMATE;
  try {
    const a = lead(); await a.view();
    const ref = await pageAssigned("Handed over with no teammate");
    await expectRejection(spawnNaming(a, ref), /kata claim/);
    await kata(["claim", ref, "--force", "--json"]);
    await claimResult(a, `kata claim ${ref}`);
    expect(a.core.tools.unboundClaim(a.ctx)).toBeUndefined();
    expect((await a.view()).text).not.toContain(`Kata parent ${ref}`);
    expect(await spawnNaming(a, ref)).toMatchObject([{ ref, ticket: true }]);
  } finally { process.env.KATA_TEAMMATE = saved; env.KATA_TEAMMATE = saved; }
});

test("a claim of a ticket no refusal hinted is still adopted as the plan parent when the plan has none", async () => {
  const a = lead(); await a.view();
  const ref = await ticketRef("Claimed without a hint");
  await claim(ref);
  await claimResult(a, `kata claim ${ref}`);
  expect((await a.view()).text).toContain(ref);
});
