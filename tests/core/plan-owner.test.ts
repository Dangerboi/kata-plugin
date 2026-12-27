import { afterEach, expect, test } from "bun:test";
import { delegatesFixture } from "./delegates-fixture";
import { testKataMeets } from "../support/kata-version";

// Every plan step, and the session's automatic parent, has an owner from its create on: Kata then offers none of them as free work.
const { lead, show, kata, childRef, fault, cwd, LEAD } = delegatesFixture();
const stepOf = async (parent: string, title: string) => (await show(await childRef(parent, title))).issue;
// The owner each `kata create` answered with, by title, before any later claim.
const createdOwners = () => {
  const owners: Record<string, unknown> = {};
  fault.rewrite = (args, out) => {
    if (args.includes("create") && out.code === 0) { const { issue } = JSON.parse(out.stdout); owners[issue.title] = issue.owner; }
    return out;
  };
  return owners;
};

test("a pending step of init and of append, and the automatic parent, have the lead's actor as owner from their create, the steps with no expiry", async () => {
  const a = lead(), owners = createdOwners();
  const parent = await a.plan(["Write the parser", "Write the export test"]);
  expect(owners[(await show(parent)).issue.title]).toBe("lead-actor");
  expect((await a.core.todo.apply(a.ctx, "append", { items: ["Update the docs"] })).failed).toBeFalsy();
  expect(owners).toMatchObject({ "Write the parser": "lead-actor", "Write the export test": "lead-actor", "Update the docs": "lead-actor" });
  for (const title of ["Write the export test", "Update the docs"]) {
    const step = await stepOf(parent, title);
    expect(step).toMatchObject({ owner: "lead-actor", metadata: { "todo.status": "pending", "todo.session": a.id } });
    expect(step.assignment_expires_on ?? null).toBeNull();
  }
});

test("a step replayed from a plan made while Kata was down has an owner too", async () => {
  const a = lead();
  fault.unreachable = () => true;
  await a.core.todo.apply(a.ctx, "init", { items: ["Local first", "Local second"] });
  fault.unreachable = undefined;
  const owners = createdOwners();
  await a.view();
  expect(owners).toMatchObject({ "Local first": "lead-actor", "Local second": "lead-actor" });
});

// A daemon with token identity records its own actor as the author and names it in `kata status`, whatever the client says.
const tokenIdentity = () => {
  fault.rewrite = (args, out) => {
    if (out.code !== 0 || !["create", "show", "status"].some(verb => args.includes(verb))) return out;
    const answer = JSON.parse(out.stdout);
    if (args.includes("status")) answer.actor = "token-actor"; else answer.issue.author = "token-actor";
    return { ...out, stdout: JSON.stringify(answer) };
  };
};

for (const fails of [false, true]) test(`a daemon that names the actor itself owns the automatic parent and the steps${fails ? ", also when the first correction failed" : ""}`, async () => {
  const a = lead();
  tokenIdentity();
  if (fails) {
    let failed = 0;
    fault.failing = args => args.includes("assign") && !failed++;
    expect((await a.core.todo.apply(a.ctx, "init", { items: ["Only step"] })).failed).toBeTruthy();
  }
  const parent = await a.plan(["Only step"]);
  fault.failing = undefined;
  expect((await show(parent)).issue.owner).toBe("token-actor");
  expect((await stepOf(parent, "Only step")).owner).toBe("token-actor");
});

test("a parent someone closed while the daemon's actor was being put on it is not taken as the plan's", async () => {
  const a = lead();
  tokenIdentity();
  fault.holding = async args => {
    if (!args.includes("assign")) return;
    fault.holding = undefined;
    await kata(["close", args[args.indexOf("assign") + 1]!, "--wontfix", "--message", "Closed by someone else between the create and the correction of its owner.", "--json"]);
  };
  const refused = await a.core.todo.apply(a.ctx, "init", { items: ["Only step"] });
  expect(refused.failed).toBeTruthy();
  expect(refused.text).toContain("is closed");
});

test("with no name to make it under, the automatic parent is made unowned and claimed, also when the first claim failed", async () => {
  const { KATA_AUTHOR, USER } = process.env, owners = createdOwners();
  delete process.env.KATA_AUTHOR; delete process.env.USER;
  let failed = 0;
  fault.failing = args => args.includes("claim") && !failed++;
  try {
    const a = lead();
    expect((await a.core.todo.apply(a.ctx, "init", { items: ["Only step"] })).failed).toBeTruthy();
    const parent = await a.plan(["Only step"]);
    const { title, owner } = (await show(parent)).issue;
    expect(owners[title] ?? null).toBeNull();
    expect(owner).toBe("lead-actor");
  } finally {
    fault.failing = undefined;
    if (KATA_AUTHOR !== undefined) process.env.KATA_AUTHOR = KATA_AUTHOR;
    if (USER !== undefined) process.env.USER = USER;
  }
});

test("a start or a block gives the step the session's teammate; until then it has none", async () => {
  const a = lead();
  const parent = await a.plan(["First", "Second", "Third"]);
  expect((await a.core.todo.apply(a.ctx, "block", { task: "Third", reason: "waiting on the vendor" })).failed).toBeFalsy();
  expect((await stepOf(parent, "Third")).metadata.teammate).toBe(LEAD);
  expect((await stepOf(parent, "First")).metadata.teammate).toBe(LEAD);
  expect((await stepOf(parent, "Second")).metadata.teammate).toBeUndefined();
});

// A later session of the same actor under another chosen teammate, on the first one's plan.
afterEach(() => { process.env.KATA_TEAMMATE = LEAD; });
const next = async (parent: string, items: string[]) => {
  process.env.KATA_TEAMMATE = "other-mate";
  const b = lead();
  const bound = await b.core.todo.apply(b.ctx, "init", { ref: parent, items });
  expect(bound.failed, bound.text).toBeFalsy();
  return b;
};

test("the steps an ended session never started are another teammate's to start, finish, add back and hand to a subagent", async () => {
  const a = lead(), items = ["First", "Start me", "Finish me", "Delegate me"];
  const parent = await a.plan([...items, "Dropped early"]);
  expect((await a.core.todo.apply(a.ctx, "drop", { task: "Dropped early", reason: "not needed" })).failed).toBeFalsy();
  await a.core.session.shutdown(a.ctx);
  const b = await next(parent, items);
  const done = await b.core.todo.apply(b.ctx, "done", { task: "Finish me", message: "Finished the step without starting it, checked by its test", evidence: ["test:bun test"] });
  expect(done.failed, done.text).toBeFalsy();
  const back = await b.core.todo.apply(b.ctx, "append", { items: ["Dropped early"] });
  expect(back.failed, back.text).toBeFalsy();
  const ref = await childRef(parent, "Delegate me");
  const [reserved] = await b.delegates.check([`Work ${ref}: do it`], undefined, { parent, workspace: cwd, leadTeammate: "other-mate", leadSession: b.id });
  expect(reserved).toMatchObject({ ref });
  const start = await b.core.todo.apply(b.ctx, "start", { task: "Start me" });
  expect(start.failed, start.text).toBeFalsy();
  expect((await stepOf(parent, "Start me")).metadata.teammate).toBe("other-mate");
  // The one the ended session had started stays its teammate's.
  expect((await b.core.todo.apply(b.ctx, "start", { task: "First" })).failed).toBeTruthy();
});

test("a running session's pending step is held, and a takeover by another teammate still gets it", async () => {
  const a = lead();
  const parent = await a.plan(["First", "Pending"]);
  const b = await next(parent, ["First", "Pending"]);
  expect((await b.core.todo.apply(b.ctx, "start", { task: "Pending" })).failed).toBeTruthy();
  const taken = await b.core.todo.apply(b.ctx, "start", { task: "Pending", takeover: true });
  expect(taken.failed, taken.text).toBeFalsy();
  expect((await stepOf(parent, "Pending")).metadata).toMatchObject({ teammate: "other-mate", "todo.session": b.id });
});

// `chosen`: the other session's KATA_TEAMMATE; without one it has omp's default.
for (const chosen of ["other-mate", undefined]) test(`a step a running session blocked without a teammate stays that session's, whatever a ticket item of ${chosen ? "another teammate" : "a default teammate"} does`, async () => {
  const a = lead();
  const parent = await a.plan(["First", "Blocked"]);
  expect((await a.core.todo.apply(a.ctx, "block", { task: "Blocked", reason: "waiting on the vendor" })).failed).toBeFalsy();
  const ref = await childRef(parent, "Blocked");
  // As a host whose sessions have no teammate leaves it.
  await kata(["meta", "unset", ref, "teammate", "--json"]);
  if (chosen) process.env.KATA_TEAMMATE = chosen; else delete process.env.KATA_TEAMMATE;
  const b = lead();
  await b.core.todo.apply(b.ctx, "init", { items: [`${ref}: check it`] });
  const started = await b.core.todo.apply(b.ctx, "start", { task: `${ref}: check it` });
  if (chosen) expect(started.failed).toBeTruthy(); else expect(started.failed, started.text).toBeFalsy();
  const { teammate, "todo.session": session } = (await show(ref)).issue.metadata;
  expect({ teammate, session }).toEqual({ teammate: undefined, session: a.id });
});

const PR = "https://github.com/o/r/pull/7", WAIT = `Waiting on merge of ${PR}`;
for (const [how, marks] of [
  ["somebody added to the wait's message", { "work.attention": "needs-human", "work.attention_msg": `${WAIT} and on the release notes` }],
  ["it is flagged stuck", { "work.attention": "stuck", "work.attention_msg": "The build host is gone", "todo.wait": JSON.stringify({ kind: "merge", prs: [PR], message: WAIT, was: ["stuck", "The build host is gone"] }) }],
] as const) test(`a finished step that waits on a merge stays its session's, also when ${how}`, async () => {
  const a = lead();
  const ref = await childRef(await a.plan(["First", "Parked"]), "Parked");
  for (const [key, value] of Object.entries({ "todo.status": "completed", "work.pr_url": PR, ...marks })) await kata(["meta", "set", ref, key, value, "--json"]);
  process.env.KATA_TEAMMATE = "other-mate";
  const b = lead();
  await b.core.todo.apply(b.ctx, "init", { items: [`${ref}: check it`] });
  expect((await b.core.todo.apply(b.ctx, "start", { task: `${ref}: check it` })).failed).toBeTruthy();
  expect((await show(ref)).issue.metadata.teammate).toBeUndefined();
});

// `completed`: finished without a start, then opened again.
for (const status of ["pending", "completed"]) for (const teammate of [LEAD, "other-mate"]) test(`a ticket item of ${teammate} may take another plan's step that nobody started and that is marked ${status}`, async () => {
  const a = lead();
  const ref = await childRef(await a.plan(["First", "Not started"]), "Not started");
  await kata(["meta", "set", ref, "todo.status", status, "--json"]);
  if (teammate !== LEAD) process.env.KATA_TEAMMATE = teammate;
  const b = lead();
  await b.core.todo.apply(b.ctx, "init", { items: [`${ref}: check it`] });
  const started = await b.core.todo.apply(b.ctx, "start", { task: `${ref}: check it` });
  expect(started.failed, started.text).toBeFalsy();
  expect((await show(ref)).issue.metadata.teammate).toBe(teammate);
});

test("another actor cannot start a step an ended session left", async () => {
  const a = lead();
  const parent = await a.plan(["First", "Pending"]);
  await a.core.session.shutdown(a.ctx);
  const ref = await childRef(parent, "Pending");
  await kata(["assign", ref, "someone-else", "--json"]);
  const b = await next(parent, ["First", "Pending"]);
  expect((await b.core.todo.apply(b.ctx, "start", { task: "Pending" })).failed).toBeTruthy();
});

test.skipIf(!testKataMeets("0.29.0"))("kata next --claim of another actor passes over a plan", async () => {
  const a = lead();
  await a.plan(["Not for others", "Nor this one"]);
  const got = await kata(["next", "--claim", "--ttl", "1h", "--as", "someone-else", "--json"]);
  expect(got).toMatchObject({ issue: null, held: false });
});
