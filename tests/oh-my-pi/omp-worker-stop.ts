import { Worker } from "node:worker_threads";

export type StartedWorker = {
  /** The worker's first message other than 'ended'; rejects with the worker's error if it dies before sending one. */
  message: Promise<any>;
  /** Settles once the worker has exited, however it got there. */
  gone: Promise<void>;
  /**
   * Ends the worker. One that already errored or exited rethrows its error at once. Otherwise it is asked to drain its
   * Kata calls and waited for with no time limit (a call may legitimately run for minutes; a worker that errors or exits
   * is seen at once and the test's own timeout covers a silent one), and terminated either way.
   */
  stop(): Promise<void>;
};

/** Starts a worker thread and records its first error, its exit and its 'ended' reply from construction on, so `stop()` sees them whenever it is called. */
export function startWorker(file: URL, workerData?: unknown): StartedWorker {
  const worker = new Worker(file, { workerData });
  let error: Error | undefined, exited = false, ended = false;
  const waiting = new Set<() => void>();
  const wake = () => { for (const w of waiting) w(); };
  const first = Promise.withResolvers<any>();
  first.promise.catch(() => {});
  const goneSignal = Promise.withResolvers<void>();
  worker.on("message", message => { if (message === "ended") { ended = true; wake(); } else first.resolve(message); });
  worker.on("error", e => { error ??= e instanceof Error ? e : new Error(String(e)); first.reject(error); wake(); });
  worker.on("exit", () => { exited = true; first.reject(error ?? new Error("the worker exited before it sent a message")); goneSignal.resolve(); wake(); });
  const stopped = () => error !== undefined || exited;
  const outcome = () => {
    if (error) throw error;
    if (!ended) throw new Error("the worker exited before it ended its store");
  };
  return {
    message: first.promise,
    gone: goneSignal.promise,
    async stop() {
      try {
        if (stopped()) return outcome();
        await new Promise<void>((resolve, reject) => {
          const check = () => {
            if (ended) resolve();
            else if (stopped()) { try { outcome(); } catch (e) { reject(e); } }
            else return;
            waiting.delete(check);
          };
          waiting.add(check);
          worker.postMessage("end");
        });
      } finally { await worker.terminate(); }
    },
  };
}


/**
 * Runs `body` with a started worker and stops it afterwards. When the body fails its error is rethrown, with a failure of
 * `stop()` attached as its `cause`; a failure of `stop()` surfaces only when the body passed.
 */
export async function withWorker<T>(file: URL, workerData: unknown, body: (worker: StartedWorker) => Promise<T>): Promise<T> {
  const worker = startWorker(file, workerData);
  let result: T;
  try { result = await body(worker); } catch (bodyError) {
    try { await worker.stop(); } catch (stopError) {
      if (bodyError instanceof Error && bodyError.cause === undefined) bodyError.cause = stopError;
    }
    throw bodyError;
  }
  await worker.stop();
  return result;
}

/** `withWorker` for a delegate worker (`omp-worker-delegate.ts`): its own copy of the omp adapter on a worker thread. */
export function withDelegateWorker<T>(workerData: Record<string, unknown>, body: (worker: StartedWorker) => Promise<T>): Promise<T> {
  return withWorker(new URL("./omp-worker-delegate.ts", import.meta.url), workerData, body);
}
