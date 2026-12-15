import { Worker } from "node:worker_threads";

/** How long `stop()` waits for the worker's 'ended' reply before giving up; a backstop, since a worker that errors or exits is seen at once. */
export const WORKER_ENDED_TIMEOUT_MS = 5000;

export type StartedWorker = {
  /** The worker's first message other than 'ended'; rejects with the worker's error if it dies before sending one. */
  message: Promise<any>;
  /** Settles once the worker has exited, however it got there. */
  gone: Promise<void>;
  /**
   * Ends the worker. One that already errored rethrows its own error at once; one that exited cleanly after ending its
   * store resolves. Otherwise it is asked to drain its Kata calls and waited for, and terminated either way.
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
        let timer: Timer | undefined;
        const settled = new Promise<void>((resolve, reject) => {
          const check = () => {
            if (ended) resolve();
            else if (stopped()) { try { outcome(); } catch (e) { reject(e); } }
            else return;
            waiting.delete(check);
          };
          waiting.add(check);
          timer = setTimeout(() => { waiting.delete(check); reject(new Error(`the worker did not end its store within ${WORKER_ENDED_TIMEOUT_MS} ms`)); }, WORKER_ENDED_TIMEOUT_MS);
          worker.postMessage("end");
        });
        try { await settled; } finally { clearTimeout(timer); }
      } finally { await worker.terminate(); }
    },
  };
}

/** Starts a delegate worker (`omp-worker-delegate.ts`): its own copy of the omp adapter on a worker thread. */
export function startDelegateWorker(workerData: Record<string, unknown>): StartedWorker {
  return startWorker(new URL("./omp-worker-delegate.ts", import.meta.url), workerData);
}
