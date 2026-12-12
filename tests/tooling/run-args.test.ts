import { expect, test } from "bun:test";
import { testArguments } from "../support/run-args";

const ALL = ["./tests/core/a.test.ts", "./tests/core/b.test.ts", "./tests/pi/pi-x.test.ts", "./tests/pi-extra/y.test.ts"];
const CWD = "/repo";

test("a folder, in any spelling, stands for the test files under it, once each", () => {
  for (const folder of ["tests/core", "./tests/core", "./tests/core/", "/repo/tests/core"]) expect(testArguments([folder], ALL, CWD)).toEqual(["./tests/core/a.test.ts", "./tests/core/b.test.ts"]);
  expect(testArguments(["tests/pi"], ALL, CWD)).toEqual(["./tests/pi/pi-x.test.ts"]);
  expect(testArguments(["tests/core/", "tests/core/b.test.ts", "./tests/pi"], ALL, CWD)).toEqual(["./tests/core/a.test.ts", "./tests/core/b.test.ts", "./tests/pi/pi-x.test.ts"]);
});

test("a list with anything but test files and folders stays as written, so bun test reads it as before", () => {
  for (const args of [
    ["tests/core", "delegates"],
    ["./tests/core", "./tests/omp"],
    ["tests"],
    ["tests/core", "plugins/claude-code/tests/wiring.test.ts"],
    ["./tests/pi", "-t", "tests/core", "--bail", "2", "--rerun-each", "2"],
  ]) expect(testArguments(args, ALL, CWD)).toEqual(args);
});
