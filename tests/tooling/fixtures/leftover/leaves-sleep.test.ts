import { test } from "bun:test";

// Not run on its own: tests/tooling/runner-leftovers.test.ts runs it under a nested runner.
test("starts a process and ends without stopping it", () => {
  Bun.spawn(["sleep", "60"], { stdio: ["ignore", "ignore", "ignore"] }).unref();
});
