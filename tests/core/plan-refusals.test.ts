import { expect, test } from "bun:test";
import { LIMITS } from "../../core/limits";
import { EVIDENCE, MESSAGE } from "../support/kata-fixture";
import { internalFailure } from "../support/kata-errors";
import { delegatesFixture } from "./delegates-fixture";

// The one-line notices a plan under a named parent nobody owns gets from the core.
const { lead, show, ticketRef, fault } = delegatesFixture();

type Lead = ReturnType<typeof lead>;
const call = (a: Lead, op: string, params: Record<string, unknown> = {}) => a.core.todo.apply(a.ctx, op, params);
const ok = async (a: Lead, op: string, params: Record<string, unknown> = {}) => {
  const result = await call(a, op, params);
  expect(result.failed, result.text).toBeFalsy();
  return result.text as string;
};
const done = (a: Lead, task: string) => ok(a, "done", { task, message: MESSAGE, evidence: EVIDENCE });

test("an init under a named parent nobody owns says so once with the claim command; the done that closes the last task says the parent stays open for the agent to close", async () => {
  const parent = await ticketRef("Named parent nobody owns");
  const a = lead();
  const unowned = `Kata: parent ${parent} has no owner`;
  const started = await ok(a, "init", { ref: parent, items: ["First step", "Second step"] });
  expect(started).toContain(unowned);
  expect(started).toContain(`kata claim ${parent}`);
  expect(started).not.toContain("no open task left");
  const first = await done(a, "First step");
  expect(first).not.toContain("Kata: ");
  const last = await done(a, "Second step");
  expect(last).toContain(`Kata: the plan has no open task left. Parent ${parent} is not the plugin's, so it stays open`);
  expect(last).toContain("close it yourself");
  expect(last).not.toContain(unowned);
  expect(await ok(a, "view")).not.toContain("Kata: ");
  expect((await show(parent)).issue.status).toBe("open");
});

test("a task appended after the plan ran out of open tasks starts a new stretch: its done says the parent stays open again", async () => {
  const parent = await ticketRef("Named parent and an appended task");
  const a = lead();
  const stays = `Kata: the plan has no open task left. Parent ${parent} is not the plugin's, so it stays open`;
  await ok(a, "init", { ref: parent, items: ["First step"] });
  expect(await done(a, "First step")).toContain(stays);
  await ok(a, "append", { items: ["Second step"] });
  expect(await done(a, "Second step")).toContain(stays);
});

test("a read of the named parent that fails for another reason than an outage leaves its line unsaid for the next result", async () => {
  const parent = await ticketRef("Named parent whose read fails once");
  const a = lead();
  const unowned = `Kata: parent ${parent} has no owner`;
  let failing = true;
  fault.refuse = (args, opts) => failing && args[0] === "show" && opts.timeout === LIMITS.parentReadMs ? internalFailure("boom") : undefined;
  expect(await ok(a, "init", { ref: parent, items: ["First step"] })).not.toContain(unowned);
  failing = false;
  expect(await ok(a, "append", { items: ["Second step"] })).toContain(unowned);
});
