import { expect, test } from "bun:test";
import { describeLeftover, fileTag, inRoot } from "../support/leftovers";

test("a leftover is named with the file its environment says it started during", () => {
  expect(describeLeftover(42, "kata daemon", ["KATA_TEST_ROOT=/r", "KATA_TEST_FILE=./tests/core/a.test.ts"])).toBe("42 kata daemon (started during ./tests/core/a.test.ts)");
  expect(describeLeftover(42, "kata daemon", ["KATA_TEST_ROOT=/r"])).toBe("42 kata daemon");
});

test("a leftover tagged with several files says it started during one of them", () => {
  expect(describeLeftover(42, "kata daemon", ["KATA_TEST_FILE=./a.test.ts ./b.test.ts"])).toBe("42 kata daemon (started during one of: ./a.test.ts ./b.test.ts)");
});

test("a leftover found without an environment says its file is unknown", () => {
  expect(describeLeftover(7, "kata events", undefined)).toBe("7 kata events (test file unknown)");
});

test("a command with several test files is tagged with all of them, one with none is not tagged", () => {
  expect(fileTag(["bun", "test", "./a.test.ts"])).toBe("./a.test.ts");
  expect(fileTag(["bun", "test", "./a.test.ts", "./b.test.ts"])).toBe("./a.test.ts ./b.test.ts");
  expect(fileTag(["bun", "test", "--bail"])).toBeUndefined();
});

test("only a process under this run's root counts", () => {
  expect(inRoot(["KATA_TEST_ROOT=/r"], "/r")).toBe(true);
  expect(inRoot(["KATA_TEST_ROOT=/r2"], "/r")).toBe(false);
});
