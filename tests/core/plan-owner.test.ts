import { expect, test } from "bun:test";
import { delegatesFixture } from "./delegates-fixture";
import { testKataMeets } from "../support/kata-version";

// Every plan step, and the session's automatic parent, has an owner from its create on: Kata then offers none of them as free work.
const { lead, show, kata, childRef, fault } = delegatesFixture();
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

test("a pending step of init and of append has the lead's actor as owner from its create, with no expiry", async () => {
  const a = lead(), owners = createdOwners();
  const parent = await a.plan(["Write the parser", "Write the export test"]);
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

test("the automatic parent has an owner from its create", async () => {
  const a = lead(), owners = createdOwners();
  const parent = await a.plan(["Only step"]);
  const { title } = (await show(parent)).issue;
  expect(owners[title]).toBe("lead-actor");
});

test("without an answer of whoami the automatic parent is made unowned, then claimed", async () => {
  const a = lead(), owners = createdOwners(), rewrite = fault.rewrite!;
  fault.rewrite = (args, out) => args[0] === "whoami" ? { code: 1, stdout: "", stderr: "kata whoami timed out" } : rewrite(args, out);
  const parent = await a.plan(["Only step"]);
  const { title, owner } = (await show(parent)).issue;
  expect(owners[title] ?? null).toBeNull();
  expect(owner).toBe("lead-actor");
});

test("the automatic parent's owner is the actor the daemon names, not the session's own name", async () => {
  const a = lead(), asked: string[][] = [];
  fault.rewrite = (args, out) => {
    if (args.includes("create")) asked.push(args);
    return args[0] === "whoami" ? { ...out, stdout: JSON.stringify({ kata_api_version: 1, actor: "token-actor", source: "daemon" }) } : out;
  };
  await a.core.todo.apply(a.ctx, "init", { items: ["Only step"] });
  const parent = asked.find(args => args.includes("kata-session-parent"))!;
  expect(parent[parent.indexOf("--owner") + 1]).toBe("token-actor");
});

test.skipIf(!testKataMeets("0.29.0"))("kata next --claim of another actor passes over a plan", async () => {
  const a = lead();
  await a.plan(["Not for others", "Nor this one"]);
  const got = await kata(["next", "--claim", "--ttl", "1h", "--as", "someone-else", "--json"]);
  expect(got).toMatchObject({ issue: null, held: false });
});
