import { expect, test } from "bun:test";
import { createAttention, type KeptAttention } from "../../core/attention";
import type { Job, Kata } from "../../core/kata-cli";
import type { KataIssue } from "../../core/model";

// Session attention across two instances of a plugin in one process (pi's /reload and /fork): which starts and ends each one sends, with every wait in the test's hands.
const JOB: Job = {};
const issue = (ref: string) => ({ short_id: ref, title: ref, status: "open", owner: "builder", metadata: { "work.attention": "ok" } }) as unknown as KataIssue;

/** One instance: the attention calls it sent as `<mode> <ref>`, and a gate that holds its ownership reads. */
function instance(env = new Map<string, string>()) {
  const sent: string[] = [];
  let gate: Promise<void> | undefined, reached = () => {}, down = false, locating: { reached(): void; open: Promise<void> } | undefined;
  const kata = {
    run: async (_job: Job, args: string[]) => { if (args[0] === "daemon") { locating?.reached(); await locating?.open; return '{"address":"unix:///d"}'; } sent.push(`${args[3]} ${args.at(-1)}`); return ""; },
    argv: (args: string[]) => args,
    fresh: (job: Job) => job,
    show: async (_job: Job, ref: string) => ({ issue: issue(ref) }),
  } as unknown as Kata;
  const attention = createAttention({ harness: "pi", namespace: "pi", executable: "kata", platform: { pid: 7, env: { get: name => env.get(name), set: (name, value) => { if (value === undefined) env.delete(name); else env.set(name, value); } } }, httpTimeout: () => undefined, kata,
    owned: async (_job, ref) => { if (down) throw new Error("Kata is down"); if (gate) { reached(); await gate; } return issue(ref); }, delegateTeammates: () => [], log: () => {} });
  return {
    attention, sent,
    enter: (id: string, refs: { ref?: string; hostRef?: string; parent?: string } = {}) => attention.enter(JOB, { id, cwd: "/w", hostCwd: "/w", ...refs }, async () => refs.parent ? attention.startParent(JOB, refs.parent, "/w") : "skipped"),
    /** Holds the next ownership reads: `reached` settles at the first, `release` lets them go. */
    hold() {
      const open = Promise.withResolvers<void>(), first = Promise.withResolvers<void>();
      gate = open.promise; reached = first.resolve;
      return { reached: first.promise, release: () => { gate = undefined; open.resolve(); } };
    },
    /** Holds the look-up of the daemon the host marker names. */
    holdLocate() {
      const open = Promise.withResolvers<void>(), first = Promise.withResolvers<void>();
      locating = { reached: first.resolve, open: open.promise };
      return { reached: first.promise, release: open.resolve };
    },
    /** Kata answers no ownership read from now on. */
    fails: () => { down = true; },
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
  // The old instance had read who owns the ref, so it is ended as a taken-over one too, which Kata ignores.
  expect(next.sent.slice(1)).toEqual("ref" in refs ? [`end ${name}`, `end ${name}`] : [`end ${name}`]);
});

test("a claim still being taken up at the last hand-over makes the next instance start nothing again", async () => {
  const old = instance(), next = instance();
  await old.enter("s", { parent: "p#parent" });
  const held = old.hold(), claiming = old.attention.startParent(JOB, "p#claim", "/w");
  await held.reached;
  next.attention.takeOver(over(old.attention.handOver(true)));
  held.release();
  expect(await claiming).toBe("skipped");
  await next.enter("s", { parent: "p#parent" });
  expect(next.sent).toEqual([]);
});

test("a session made again by the next instance goes on after another reload without another start", async () => {
  const old = instance(), second = instance(), third = instance();
  const held = old.hold(), entering = old.enter("s", { parent: "p#parent" });
  await held.reached;
  second.attention.takeOver(over(old.attention.handOver(true)));
  held.release(); await entering;
  await second.enter("s", { parent: "p#parent" });
  third.attention.takeOver(over(second.attention.handOver(true)));
  await third.enter("s", { parent: "p#parent" });
  await third.end();
  expect([second.sent, third.sent]).toEqual([["start p#parent"], ["end p#parent"]]);
});

test("a cut-off session taken over with attention off ends nothing before it ends", async () => {
  const source = instance(), fork = instance(), next = instance();
  await source.enter("s"); await source.attention.startParent(JOB, "p#ticket", "/w");
  fork.attention.takeOver(over(source.attention.handOver(true)));
  const held = fork.hold(), entering = fork.enter("f", { parent: "p#parent" });
  await held.reached;
  next.attention.takeOver(over(fork.attention.handOver(true)));
  held.release(); await entering;
  next.attention.use(undefined);
  await next.enter("f", { parent: "p#parent" });
  expect(next.sent).toEqual([]);
  await next.end();
  expect(next.sent).toEqual(["end p#ticket"]);
});

for (const [form, taken] of [["start fails", { ref: "p#ref", hostRef: "p#ref" }], ["bind found no ref", {}]] as const) test(`the host marker a cut-off session published is withdrawn at the end, though the next instance's ${form}`, async () => {
  const env = new Map<string, string>(), old = instance(env), next = instance(env);
  const reading = Promise.withResolvers<void>(), open = Promise.withResolvers<void>();
  const entering = old.attention.enter(JOB, { id: "s", cwd: "/w", hostCwd: "/w", ref: "p#ref", hostRef: "p#ref", parent: "p#parent" }, async () => { reading.resolve(); await open.promise; return "skipped"; });
  await reading.promise;
  expect([...env.keys()]).toEqual(["KATA_ATTENTION_HOST"]);
  next.attention.takeOver(over(old.attention.handOver(true)));
  open.resolve(); await entering;
  next.fails();
  await next.enter("s", taken);
  await next.end();
  expect([...env.keys()]).toEqual([]);
});

for (const [form, prepare] of [
  ["start fails", next => next.fails()],
  ["starts belong to Kata's own hook", next => next.attention.use("pi", true)],
  ["attention is off", next => next.attention.use(undefined)],
] as [string, (next: ReturnType<typeof instance>) => void][]) test(`the host marker of a forked session is withdrawn by the end of the fork, though the fork's ${form}`, async () => {
  const env = new Map<string, string>(), source = instance(env), fork = instance(env);
  await source.enter("s", { ref: "p#ref", hostRef: "p#ref" });
  expect([...env.keys()]).toEqual(["KATA_ATTENTION_HOST"]);
  fork.attention.takeOver(over(source.attention.handOver(true)));
  prepare(fork);
  await fork.enter("f", { ref: "p#ref", hostRef: "p#ref" });
  await fork.end();
  expect([...env.keys()]).toEqual([]);
});

test("an instance that handed its session over publishes no host marker any more", async () => {
  const env = new Map<string, string>(), old = instance(env);
  const locate = old.holdLocate(), entering = old.enter("s", { ref: "p#ref", hostRef: "p#ref" });
  await locate.reached;
  old.attention.handOver(true);
  locate.release(); await entering;
  expect([...env.keys()]).toEqual([]);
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
