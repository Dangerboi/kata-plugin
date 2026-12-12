import { expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import path from "node:path";

// The Python shim's own tests (tests/hermes), run with the python3 on PATH so the suite, the gate and CI run them with no step of their own.
test("the Hermes shim's Python tests pass", () => {
  const run = spawnSync("python3", ["-m", "unittest", "discover", "-s", "tests/hermes", "-p", "test_*.py"], { cwd: path.join(import.meta.dir, "../.."), encoding: "utf8", timeout: 60_000 });
  if (run.status !== 0) console.error(run.stderr || run.error?.message);
  expect(run.status).toBe(0);
}, 70_000);
