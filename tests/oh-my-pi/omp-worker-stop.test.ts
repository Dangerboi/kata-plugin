import { expect, test } from "bun:test";
import { startWorker } from "./omp-worker-stop";

const outcomeOf = (stop: Promise<void>) => Promise.race([stop.then(() => "resolved", (error: Error) => error), Bun.sleep(3000).then(() => "hung")]);

test("a worker that threw and exited before stop() was called makes stop() reject at once with its own error", async () => {
  const worker = startWorker(new URL("./omp-worker-throws.ts", import.meta.url));
  await worker.gone;
  const outcome = await outcomeOf(worker.stop());
  expect(outcome).toBeInstanceOf(Error);
  expect((outcome as Error).message).toContain("worker failed on purpose");
}, 10_000);

test("a worker that dies while stop() waits makes stop() reject with its error", async () => {
  const worker = startWorker(new URL("./omp-worker-dies-on-end.ts", import.meta.url));
  const outcome = await outcomeOf(worker.stop());
  expect(outcome).toBeInstanceOf(Error);
  expect((outcome as Error).message).toContain("worker died while ending");
}, 10_000);

test("a healthy worker drains and stop() resolves", async () => {
  const worker = startWorker(new URL("./omp-worker-drains.ts", import.meta.url));
  expect(await outcomeOf(worker.stop())).toBe("resolved");
  await worker.gone;
}, 10_000);
