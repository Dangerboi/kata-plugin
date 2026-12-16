import { expect, test } from "bun:test";
import { existsSync } from "node:fs";

const LEAVES = "./tests/tooling/fixtures/leftover/leaves-sleep.test.ts";
const LONG = "./tests/tooling/fixtures/leftover/runs-long.test.ts";

// The per-file check reads process environments from /proc.
test.skipIf(!existsSync("/proc/self/environ"))("the runner fails a file that left a process running when it ended, while another file is still running, and names only that file", async () => {
  const binary = process.env.KATA_TEST_EXECUTABLE;
  if (!binary) throw new Error("KATA_TEST_EXECUTABLE is not set; run this file through tests/run.ts");
  const run = Bun.spawn([process.execPath, "tests/run.ts", LEAVES, LONG], {
    env: { ...process.env, KATA_TEST_JOBS: "2" }, stdout: "pipe", stderr: "pipe",
  });
  const [out, err, code] = await Promise.all([new Response(run.stdout).text(), new Response(run.stderr).text(), run.exited]);
  expect(code).not.toBe(0);
  expect(err).toContain(`${LEAVES} left 1 process(es)`);
  expect(err).toContain("sleep 60 (started during " + LEAVES + ")");
  expect(err).not.toContain(`${LONG} left`);
  expect(out).toContain(`FAILED ${LEAVES}`);
  expect(out).not.toContain(`FAILED ${LONG}`);
}, 60_000);
