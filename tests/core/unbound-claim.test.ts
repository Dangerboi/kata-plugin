import { expect, test } from "bun:test";
import { LIMITS } from "../../core/limits";
import { delegatesFixture } from "./delegates-fixture";
import { expectRejection } from "../support/kata-fixture";
import { testKataMeets } from "../support/kata-version";

// A shell claim the plugin does not read as binding: a delegate adopts the issue instead of opening a parent, and the lead is told it did not bind.
const { kata, env, fault, show, sessionParents, lead, LEAD, ticketRef, reportsOf } = delegatesFixture();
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
// A ticket made on Kata's page carries no teammate, and Kata's own claim writes none: the fixture's KATA_TEAMMATE is taken off the ticket and the claims run without it.
const NO_MATE = { KATA_TEAMMATE: "" };
const pageTicket = async (title: string) => { const ref = await ticketRef(title); await kata(["meta", "unset", ref, "teammate", "--json"]); return ref; };
const pageAssigned = async (title: string) => { const ref = await pageTicket(title); await kata(["claim", ref, "--as", "someone-else", "--json"], undefined, NO_MATE); return ref; };
const claimAsLead = (ref: string) => kata(["claim", ref, "--force", "--json"], undefined, NO_MATE);
const spawnNaming = (a: ReturnType<typeof lead>, ref: string) => a.delegates.check([`Work ${ref}`], undefined, undefined);
// The lead is told to claim `ref`; Kata's claim of it (what the lead then runs) is applied here without the hook.
const hinted = async (a: ReturnType<typeof lead>, title: string) => { const ref = await pageAssigned(title); await expectRejection(spawnNaming(a, ref), /kata claim/); return ref; };
const withoutTeammate = async (run: () => Promise<void>) => {
  const saved = process.env.KATA_TEAMMATE;
  delete process.env.KATA_TEAMMATE; delete env.KATA_TEAMMATE;
  try { await run(); } finally { process.env.KATA_TEAMMATE = saved; env.KATA_TEAMMATE = saved; }
};
const needsClaim = testKataMeets("0.27.0");
// A lead with attention on: the session is started, as a host does.
const attended = async () => { const a = lead(); await a.core.session.start(a.ctx); await a.view(); return a; };

test("a lead with a teammate that claims a hinted ticket in one call: the teammate is written, the expiry dropped, attention started, and no plan parent made", async () => {
  if (!needsClaim) return;
  const a = await attended();
  const ref = await hinted(a, "Handed over with a teammate");
  await claimAsLead(ref);
  await kata(["claim", ref, "--ttl", "1h", "--json"], undefined, NO_MATE);
  expect((await show(ref)).issue.metadata?.teammate).toBeUndefined();
  expect((await show(ref)).issue.assignment_expires_on).toBeTruthy();
  await claimResult(a, `kata claim ${ref}`);
  const after = await show(ref);
  expect(after.issue.metadata?.teammate).toBe(LEAD);
  expect(after.issue.assignment_expires_on).toBeFalsy();
  expect(after.issue.metadata?.["work.attention"]).toBe("ok");
  expect(a.core.tools.unboundClaim(a.ctx)).toBeUndefined();
  expect(await sessionParents("omp", a.id, true)).toEqual([]);
  expect((await a.view()).text).not.toContain(`Kata parent ${ref}`);
  expect(await spawnNaming(a, ref)).toMatchObject([{ ref, ticket: true }]);
});

test("a lead without a teammate that claims a hinted ticket gets the same, minus the teammate write", async () => {
  if (!needsClaim) return;
  await withoutTeammate(async () => {
    const a = await attended();
    const ref = await hinted(a, "Handed over with no teammate");
    await claimAsLead(ref);
    await claimResult(a, `kata claim ${ref}`);
    const after = await show(ref);
    expect(after.issue.metadata?.teammate).toBeUndefined();
    expect(after.issue.assignment_expires_on).toBeFalsy();
    expect(after.issue.metadata?.["work.attention"]).toBe("ok");
    expect(await sessionParents("omp", a.id, true)).toEqual([]);
    expect(await spawnNaming(a, ref)).toMatchObject([{ ref, ticket: true }]);
  });
});

test("a hinted ticket the claim did not give this session (another name still owns it) is written nothing and gets no attention", async () => {
  if (!needsClaim) return;
  const a = await attended();
  const ref = await hinted(a, "Still owned by someone else");
  await claimResult(a, `kata claim ${ref}`);
  const after = await show(ref);
  expect(after.issue.owner).toBe("someone-else");
  expect(after.issue.metadata?.teammate).toBeUndefined();
  expect(after.issue.metadata?.["work.attention"]).toBeUndefined();
});

test("a hinted planned ticket item is claimed as a planned ticket is: its teammate is written, no attention starts, and the plan keeps its parent", async () => {
  if (!needsClaim) return;
  const a = await attended();
  const parent = await a.plan(["Own step"]);
  const ref = await pageTicket("Planned and handed over");
  expect((await a.core.todo.apply(a.ctx, "append", { items: [`${ref}: Handed step`] })).failed).toBeFalsy();
  await kata(["claim", ref, "--as", "someone-else", "--json"], undefined, NO_MATE);
  const refused = await a.core.todo.apply(a.ctx, "start", { task: "Handed step" });
  expect(refused.failed).toBeTruthy();
  expect(refused.text).toContain(`kata claim ${ref}`);
  await claimAsLead(ref);
  await claimResult(a, `kata claim ${ref}`);
  const after = await show(ref);
  expect(after.issue.metadata?.teammate).toBe(LEAD);
  expect(after.issue.metadata?.["work.attention"]).toBeUndefined();
  expect((await a.view()).text).toContain(parent);
  expect((await a.core.todo.apply(a.ctx, "start", { task: "Handed step" })).failed).toBeFalsy();
});

test("a hinted claim that exited non-zero after Kata applied it is not adopted as the plan parent later", async () => {
  if (!needsClaim) return;
  const a = await attended();
  const ref = await hinted(a, "Claimed then timed out");
  await claimAsLead(ref);
  await kata(["meta", "set", ref, "teammate", LEAD, "--json"]);
  await claimResult(a, `kata claim ${ref}`, 7);
  await a.scout("hinted-scout", "Two folders.");
  expect(await reportsOf(ref)).toEqual([]);
  expect((await sessionParents("omp", a.id, true)).length).toBe(1);
});

test("a hinted claim Kata refuses is an ordinary ref again: a later claim of it for a first plan is adopted", async () => {
  if (!needsClaim) return;
  const a = await attended();
  const ref = await hinted(a, "Hinted then refused");
  await claimResult(a, `kata claim ${ref} --if-unowned`, 5, "ERR claim already_claimed");
  await claimAsLead(ref);
  await kata(["meta", "set", ref, "teammate", LEAD, "--json"]);
  await claimResult(a, `kata claim ${ref}`);
  expect((await a.view()).text).toContain(ref);
});

test("a bare id that Kata resolves to another project's ticket is not a hinted claim, though the hinted ticket's short id is the same", async () => {
  if (!needsClaim) return;
  const other = `other${Date.now()}`;
  await kata(["projects", "create", other, "--json"]);
  const otherId = (await kata(["projects", "list", "--json"])).projects.find((p: { name: string }) => p.name === other).id;
  const a = await attended();
  const ref = await hinted(a, "Hinted in this project");
  const short = ref.split("#")[1]!;
  // The folder's `kata show <short>` answers with the other project's ticket of that short id.
  fault.rewrite = (args, out) => {
    if (args[0] !== "show" || !args.includes(short)) return out;
    const shown = JSON.parse(out.stdout);
    shown.issue.project_id = otherId;
    return { ...out, stdout: JSON.stringify(shown) };
  };
  try {
    await claimResult(a, `kata claim ${short} | tail -1`);
    expect(a.core.tools.unboundClaim(a.ctx)).toContain(short);
  } finally { delete fault.rewrite; }
});

test("a claim of a ticket no refusal hinted is still adopted as the plan parent when the plan has none", async () => {
  const a = lead(); await a.view();
  const ref = await ticketRef("Claimed without a hint");
  await claim(ref);
  await claimResult(a, `kata claim ${ref}`);
  expect((await a.view()).text).toContain(ref);
});

test("a hinted claim is kept and not adopted when Kata is slower than the bound the hook waits", async () => {
  if (!needsClaim) return;
  const a = await attended();
  const ref = await hinted(a, "Hinted under a tiny bound");
  await claimAsLead(ref);
  const limits = LIMITS as { boundMs: number }, previous = limits.boundMs;
  limits.boundMs = 1;
  try { await claimResult(a, `kata claim ${ref}`); } finally { limits.boundMs = previous; }
  // The view queues behind the claim's job, so what it shows is what the job decided.
  expect((await a.view()).text).not.toContain(`Kata parent ${ref}`);
  expect(a.core.tools.unboundClaim(a.ctx)).toBeUndefined();
  expect((await show(ref)).issue.metadata?.teammate).toBe(LEAD);
  expect(await sessionParents("omp", a.id, true)).toEqual([]);
});

test("a piped hinted claim is kept too, and leaves the ref hinted for the claim that proves it", async () => {
  if (!needsClaim) return;
  const a = await attended();
  const ref = await hinted(a, "Hinted and piped");
  await claimAsLead(ref);
  await claimResult(a, `kata claim ${ref} | tail -1`);
  await a.view();
  expect(a.core.tools.unboundClaim(a.ctx)).toBeUndefined();
  expect((await show(ref)).issue.metadata?.teammate).toBe(LEAD);
  // Still hinted: the proven claim is kept (attention starts, no parent), not adopted.
  await kata(["meta", "unset", ref, "teammate", "--json"]);
  await claimResult(a, `kata claim ${ref}`);
  const after = await show(ref);
  expect(after.issue.metadata?.teammate).toBe(LEAD);
  expect(after.issue.metadata?.["work.attention"]).toBe("ok");
  expect(await sessionParents("omp", a.id, true)).toEqual([]);
});

test("a piped hinted claim the session owns drops the expiry and starts attention, as a proven one does, and still makes no plan parent", async () => {
  if (!needsClaim) return;
  const a = await attended();
  const ref = await hinted(a, "Hinted, piped and owned");
  await claimAsLead(ref);
  await kata(["claim", ref, "--ttl", "1h", "--json"], undefined, NO_MATE);
  await claimResult(a, `kata claim ${ref} | tail -1`);
  await a.view();
  const after = await show(ref);
  expect(after.issue.assignment_expires_on).toBeFalsy();
  expect(after.issue.metadata?.["work.attention"]).toBe("ok");
  expect(a.core.tools.unboundClaim(a.ctx)).toBeUndefined();
  expect(await sessionParents("omp", a.id, true)).toEqual([]);
});

test("a proven hinted claim whose teammate write fails is still kept: never adopted as the plan parent, never told as unbound", async () => {
  if (!needsClaim) return;
  const a = await attended();
  const ref = await hinted(a, "Hinted and the write fails");
  await claimAsLead(ref);
  fault.failing = args => args[0] === "meta";
  try { await claimResult(a, `kata claim ${ref}`); await a.view(); } finally { fault.failing = undefined; }
  expect(a.core.tools.unboundClaim(a.ctx)).toBeUndefined();
  await a.scout("write-scout", "Nothing to adopt.");
  expect(await reportsOf(ref)).toEqual([]);
  expect((await sessionParents("omp", a.id, true)).length).toBe(1);
});

test("a later failed claim of a ref whose hint is spent is an ordinary claim: the old note's kept outcome does not hold for it", async () => {
  if (!needsClaim) return;
  const a = await attended();
  const ref = await hinted(a, "Hinted, proven, then claimed again");
  await claimAsLead(ref);
  await claimResult(a, `kata claim ${ref}`);
  await claimResult(a, `kata claim ${ref}`, 7);
  await a.scout("again-scout", "One folder.");
  expect((await reportsOf(ref)).map(c => c.body)).toHaveLength(1);
});

test("a piped hinted claim is neither told as unbound nor adoptable in the window before the claim's job decides it", async () => {
  if (!needsClaim) return;
  const a = await attended();
  const ref = await hinted(a, "Hinted and undecided");
  await claimAsLead(ref);
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  fault.holding = args => (args[0] === "show" ? gate : Promise.resolve());
  const limits = LIMITS as { boundMs: number }, previous = limits.boundMs;
  limits.boundMs = 1;
  try { await claimResult(a, `kata claim ${ref} | tail -1`); } finally { limits.boundMs = previous; }
  // The job has not read the issue: nothing says bind it.
  expect(a.core.tools.unboundClaim(a.ctx)).toBeUndefined();
  release();
  await a.view();
  expect(a.core.tools.unboundClaim(a.ctx)).toBeUndefined();
  expect((await show(ref)).issue.metadata?.teammate).toBe(LEAD);
  expect(await sessionParents("omp", a.id, true)).toEqual([]);
});

test("a hinted claim whose issue cannot be read stays hinted and is held, never adopted as the plan parent", async () => {
  if (!needsClaim) return;
  const a = await attended();
  const ref = await hinted(a, "Hinted and unreadable");
  await claimAsLead(ref);
  fault.failing = args => args[0] === "show";
  try { await claimResult(a, `kata claim ${ref} | tail -1`); await a.view(); } finally { fault.failing = undefined; }
  await a.scout("held-scout", "Nothing to adopt.");
  expect(await reportsOf(ref)).toEqual([]);
  expect(a.core.tools.unboundClaim(a.ctx)).toBeUndefined();
  // Still hinted: the claim that now reads the issue is kept as the lead's own work.
  await claimResult(a, `kata claim ${ref}`);
  expect((await show(ref)).issue.metadata?.teammate).toBe(LEAD);
});

test("a lead with a teammate that owns a ticket Kata's claim left without one is told the meta command, whether or not the plugin saw the claim", async () => {
  if (!needsClaim) return;
  const a = await attended();
  const ref = await pageAssigned("Claimed outside the hook");
  await claimAsLead(ref);
  await expectRejection(spawnNaming(a, ref), new RegExp(`kata meta set ${ref} teammate ${LEAD}`));
  await kata(["meta", "set", ref, "teammate", LEAD, "--json"]);
  expect(await spawnNaming(a, ref)).toMatchObject([{ ref, ticket: true }]);
});

test("a lead without a teammate is told no meta command for a ticket it owns", async () => {
  if (!needsClaim) return;
  await withoutTeammate(async () => {
    const a = await attended();
    const ref = await pageTicket("Owned by a lead without a teammate");
    await claimAsLead(ref);
    expect(await spawnNaming(a, ref)).toMatchObject([{ ref, ticket: true }]);
  });
});

test("a refusal only the user sees (the native mirror's failure line) does not make a later claim a hinted one", async () => {
  if (!needsClaim) return;
  const a = await attended();
  await a.plan(["Own step"]);
  const ref = await pageTicket("Refused to the user only");
  const item = `${ref}: Mirror step`;
  expect((await a.core.todo.apply(a.ctx, "append", { items: [item] })).failed).toBeFalsy();
  await kata(["claim", ref, "--as", "someone-else", "--json"], undefined, NO_MATE);
  const phases = (status: "pending" | "in_progress") => [{ name: "Tasks", tasks: [{ content: item, status }] }];
  await a.core.todo.mirror(a.ctx, phases("pending"));
  await a.core.todo.mirror(a.ctx, phases("in_progress"));
  await claimAsLead(ref);
  await claimResult(a, `kata claim ${ref}`);
  // A hinted claim writes the session's teammate; this one was never hinted.
  expect((await show(ref)).issue.metadata?.teammate).toBeUndefined();
});
