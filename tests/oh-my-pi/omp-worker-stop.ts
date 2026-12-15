// Either a web `Worker` (events through addEventListener) or a `node:worker_threads` one (`on`): the tests use both.
type StoppableWorker = { postMessage(message: unknown): void; terminate(): unknown } & (
  | { addEventListener(event: string, listener: (event: any) => void): unknown }
  | { on(event: string, listener: (...args: any[]) => void): unknown }
);

/**
 * Ends a delegate worker (`omp-worker-delegate.ts`): asks it to drain its Kata calls, waits for it to say so, then
 * terminates it. A worker that errors or exits first rejects at once with its own error, so a test sees the cause and
 * not a hang to its timeout. The worker is terminated either way.
 */
export async function stopWorker(worker: StoppableWorker): Promise<void> {
  const listen = (event: "message" | "error" | "close", handle: (value: any) => void) => {
    if ("addEventListener" in worker) worker.addEventListener(event, e => handle(event === "message" ? e.data : event === "error" ? e.error ?? new Error(e.message) : e));
    else worker.on(event === "close" ? "exit" : event, handle);
  };
  try {
    await new Promise<void>((resolve, reject) => {
      listen("message", message => { if (message === "ended") resolve(); });
      listen("error", reject);
      listen("close", () => reject(new Error("the worker exited before it ended its store")));
      worker.postMessage("end");
    });
  } finally { await worker.terminate(); }
}
