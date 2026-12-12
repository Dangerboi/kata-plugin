import { expect, test } from "bun:test";
import { realKata } from "../support/kata-fixture";

// The daemon's lifecycle compare-and-set contract the plugins rely on: every ownership or lifecycle change moves the revision a guarded write is checked against.
const { kata: call } = realKata({ prefix: "revisions", author: "revision-a", project: "revision-conformance" });
const kata = (args: string[]) => call([...args, "--json"]);
const create = async (title: string) => (await kata(["create", title, "--force-new"])).issue;

test("a claim and a forced reassignment each move the revision", async () => {
  const original = await create("Ownership revision contract");
  const claimed = (await kata(["claim", original.short_id, "--if-unowned"])).issue;
  const reassigned = (await kata(["claim", original.short_id, "--as", "revision-b", "--force"])).issue;
  expect(claimed.owner).toBe("revision-a");
  expect(reassigned.owner).toBe("revision-b");
  expect(claimed.revision).toBeGreaterThan(original.revision);
  expect(reassigned.revision).toBeGreaterThan(claimed.revision);
});

test("a close moves the revision, and a reopen moves it by exactly one", async () => {
  const original = await create("Closure revision contract");
  const closed = (await kata(["close", original.short_id, "--wontfix", "--message", "Retired the isolated closure revision conformance fixture after validating the daemon contract."])).issue;
  const reopened = (await kata(["reopen", original.short_id])).issue;
  expect(closed.status).toBe("closed");
  expect(closed.revision).toBeGreaterThan(original.revision);
  expect(reopened.status).toBe("open");
  expect(reopened.revision).toBe(closed.revision + 1);
});

test("a label write's output shows the revision `show` reports once the write is done", async () => {
  const { short_id: ref } = await create("Label revision contract");
  const revisionOf = async () => (await kata(["show", ref])).issue.revision as number;
  const labelled = (await kata(["label", "add", ref, "conformance"])).issue;
  expect(labelled.revision).toBe(await revisionOf());
  const unlabelled = (await kata(["label", "rm", ref, "conformance"])).issue;
  expect(unlabelled.revision).toBe(await revisionOf());
});
