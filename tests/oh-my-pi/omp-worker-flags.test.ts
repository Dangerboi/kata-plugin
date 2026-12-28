import { BroadcastChannel } from "node:worker_threads";
import { CHANNEL, joinBus, records, registerLead } from "../../plugins/oh-my-pi/src/worker-bus";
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

test("a claim a delegate on a worker thread makes reaches the lead", async () => {
  const id = `claims-${crypto.randomUUID()}`, lead = `${id}-lead`;
  const got = Promise.withResolvers<unknown>();
  joinBus(error => got.reject(error));
  registerLead(lead, { noteClaimed: (_record: unknown, claim: unknown) => got.resolve(claim) } as never, () => undefined, Symbol(id));
  records.put({ id, sessionId: `${id}-session`, leadSessionId: lead, ref: "demo#8nch" } as never);
  let claim: unknown;
  await withWorker(new URL("./omp-worker-claim.ts", import.meta.url), { id }, async () => { claim = await Promise.race([got.promise, Bun.sleep(5000).then(() => "nothing arrived")]); });
  expect(claim).toEqual({ ref: "demo#8nch", ttl: 3600, at: 1 });
});
