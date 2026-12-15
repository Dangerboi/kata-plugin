import { expect, test } from "bun:test";
import { stopWorker } from "./omp-worker-stop";

test("a worker that died with an error makes stopWorker reject with that error, not hang", async () => {
  const worker = new Worker(new URL("./omp-worker-throws.ts", import.meta.url));
  const outcome = await Promise.race([stopWorker(worker).then(() => "resolved", (error: Error) => error), Bun.sleep(3000).then(() => "hung")]);
  expect(outcome).toBeInstanceOf(Error);
  expect((outcome as Error).message).toContain("worker failed on purpose");
}, 10_000);
