import { expect, test } from "bun:test";
import { createAttention, type KeptAttention } from "../../core/attention";
import type { Job, Kata } from "../../core/kata-cli";
import type { KataIssue } from "../../core/model";

// Session attention across two instances of a plugin in one process (pi's /reload and /fork): which starts and ends each one sends, with every wait in the test's hands.
const JOB: Job = {};
const issue = (ref: string) => ({ short_id: ref, title: ref, status: "open", owner: "builder", metadata: { "work.attention": "ok" } }) as unknown as KataIssue;

/** One instance: the attention calls it sent as `<mode> <ref>`, and a gate that holds its ownership reads. */
function instance(harness: string | undefined = "pi") {
  const sent: string[] = [];
  let gate: Promise<void> | undefined, reached = () => {};
  const kata = {
    run: async (_job: Job, args: string[]) => { sent.push(`${args[3]} ${args.at(-1)}`); return {}; },
    argv: (args: string[]) => args,
    fresh: (job: Job) => job,
    show: async (_job: Job, ref: string) => ({ issue: issue(ref) }),
  } as unknown as Kata;
  const attention = createAttention({ harness, namespace: "pi", executable: "kata", platform: { pid: 7, env: { get: () => undefined, set: () => {} } }, httpTimeout: () => undefined, kata,
    owned: async (_job, ref) => { if (gate) { reached(); await gate; } return issue(ref); }, delegateTeammates: () => [], log: error => { throw error; } });
  return {
    attention, sent,
    enter: (id: string, refs: { ref?: string; parent?: string } = {}) => attention.enter(JOB, { id, cwd: "/w", hostCwd: "/w", ...refs }, async () => refs.parent ? attention.startParent(JOB, refs.parent, "/w") : "skipped"),
    /** Holds the next ownership reads: `reached` settles at the first, `release` lets them go. */
    hold() {
      const open = Promise.withResolvers<void>(), first = Promise.withResolvers<void>();
      gate = open.promise; reached = first.resolve;
      return { reached: first.promise, release: () => { gate = undefined; open.resolve(); } };
    },
    end: () => attention.release()(JOB),
  };
}
const over = (kept: KeptAttention | undefined) => { if (!kept) throw new Error("nothing was handed over"); return kept; };

for (const refs of [{ ref: "p#ref" }, { parent: "p#parent" }]) test(`a session handed over while its own start (${Object.keys(refs)[0]}) is still being checked is started by the next instance, once`, async () => {
  const [name] = Object.values(refs), old = instance(), next = instance();
  const held = old.hold(), entering = old.enter("s", refs);
  await held.reached;
  next.attention.takeOver(over(old.attention.handOver(true)));
  held.release(); await entering;
  await next.enter("s", refs);
  expect([old.sent, next.sent]).toEqual([[], [`start ${name}`]]);
  await next.end();
  expect(new Set(next.sent.slice(1))).toEqual(new Set([`end ${name}`]));
});

test("a session whose starts were made goes on after a reload without another start", async () => {
  const old = instance(), next = instance();
  await old.enter("s", { ref: "p#ref", parent: "p#parent" });
  next.attention.takeOver(over(old.attention.handOver(true)));
  await next.enter("s", { ref: "p#ref", parent: "p#parent" });
  expect(next.sent).toEqual([]);
});

test("a bind of the old instance that lands after the last hand-over leaves the session to the fork that takes it", async () => {
  const source = instance(), reloaded = instance(), fork = instance();
  await source.enter("s"); await source.attention.startParent(JOB, "p#ticket", "/w");
  reloaded.attention.takeOver(over(source.attention.handOver(true)));
  fork.attention.takeOver(over(reloaded.attention.handOver(true)));
  await reloaded.enter("s");
  await fork.enter("f");
  expect([...reloaded.sent, ...fork.sent]).toEqual([]);
  await fork.end();
  expect(fork.sent).toEqual(["end p#ticket"]);
});

test("an instance that is leaving ends nothing when its bind finds no harness", async () => {
  const source = instance(), fork = instance(), next = instance();
  await source.enter("s"); await source.attention.startParent(JOB, "p#ticket", "/w");
  fork.attention.takeOver(over(source.attention.handOver(true)));
  next.attention.takeOver(over(fork.attention.handOver()));
  fork.attention.use(undefined);
  await fork.enter("f");
  expect(fork.sent).toEqual([]);
  await next.enter("f");
  await next.end();
  expect(next.sent).toEqual(["end p#ticket"]);
});

test("nothing starts after the last hand-over, also when the old instance is shut down again", async () => {
  const old = instance();
  await old.enter("s");
  old.attention.handOver(true);
  old.attention.handOver();
  expect(await old.attention.startParent(JOB, "p#late", "/w")).toBe("skipped");
  await old.enter("t", { ref: "p#other" });
  await old.end();
  expect(old.sent).toEqual([]);
});
