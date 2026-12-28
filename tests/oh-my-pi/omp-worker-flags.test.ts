import { BroadcastChannel } from "node:worker_threads";
import { CHANNEL } from "../../plugins/oh-my-pi/src/worker-bus";
import { expect, test } from "bun:test";
import { withWorker } from "./omp-worker-stop";

test("a delegate on a worker thread sends the lead its flag when it sets it, and not again with a later save", async () => {
  const id = `flags-${crypto.randomUUID()}`, kinds: string[] = [];
  const news = Promise.withResolvers<void>();
  const channel = new BroadcastChannel(CHANNEL);
  channel.onmessage = (event: unknown) => {
    const { data } = event as { data: { id?: string; kind: string } };
    if (data.id !== id) return;
    kinds.push(data.kind);
    // One channel delivers in order: the later save's news is the last message.
    if (data.kind === "doneTickets") news.resolve();
  };
  try {
    await withWorker(new URL("./omp-worker-flags.ts", import.meta.url), { id }, async () => { await news.promise; });
  } finally { channel.close(); }
  expect(kinds).toEqual(["leftFlag", "doneTickets"]);
});
