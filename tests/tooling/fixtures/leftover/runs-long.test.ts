import { test } from "bun:test";

// Not run on its own: tests/tooling/runner-leftovers.test.ts runs it beside a file that leaves a process.
test("still running when the other file ends", async () => { await Bun.sleep(5000); });
