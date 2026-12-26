import { expect, test } from "bun:test";
import { createAttention, type KeptAttention } from "../../core/attention";
import type { Platform } from "../../core/platform";
import { HoldRefused, OwnershipRefused } from "../../core/issue-guard";
import { KataError, type Job, type Kata } from "../../core/kata-cli";
import { LIMITS } from "../../core/limits";
import { CLAIM_EXPIRED, SESSION_ENDED, type KataIssue } from "../../core/model";

// Session attention across two instances of a plugin in one process (pi's /reload and /fork): which starts and ends each one sends, with every wait in the test's hands.
const JOB: Job = {};
const issue = (ref: string) => ({ short_id: ref, title: ref, status: "open", owner: "builder", metadata: { "work.attention": "ok" } }) as unknown as KataIssue;

/** The environment of one process over `env`: instances given the same one are the sessions of one host. */
const environment = (env: Map<string, string>): Platform["env"] => ({ get: name => env.get(name), set: (name, value) => { if (value === undefined) env.delete(name); else env.set(name, value); } });

/** One instance: the attention calls it sent as `<mode> <ref>` (a held start once it lands), and gates that hold its ownership reads and start calls. */
function instance(env = new Map<string, string>(), sent: string[] = [], detached = false, shared = environment(env)) {
  const logged: string[] = [];
  let clock = 0, owner = "builder", unlocatable = false, expires: string | undefined;
  let outage: Error | undefined, refusal: Error | undefined, hanging = false, reads = 0, metadata: Record<string, string> = { "work.attention": "ok" }, starts: { ref: string; reached(): void; open: Promise<void> } | undefined, onEnd: { ref: string; sent(): void } | undefined;
  let gate: Promise<void> | undefined, reached = () => {}, locating: { reached(): void; open: Promise<void> } | undefined;
  let qualified: string | undefined, racing = false, follows = true, reading: { reached(): void; open: Promise<void> } | undefined;
  const kata = {
    run: async (_job: Job, args: string[]) => { if (args[0] === "daemon") { locating?.reached(); await locating?.open; if (unlocatable) throw new KataError("the look-up timed out", { exit: -1, killed: true }); return '{"address":"unix:///d"}'; } if (args[3] === "start" && hanging) throw new KataError("the start timed out", { exit: -1, killed: true }); if (args[3] === "start" && starts && args.at(-1) === starts.ref) { starts.reached(); await starts.open; } sent.push(`${args[3]} ${args.at(-1)}`); if (args[3] === "end" && onEnd && args.at(-1) === onEnd.ref) onEnd.sent(); return ""; },
    argv: (args: string[]) => args,
    fresh: (job: Job) => job,
    show: async (_job: Job, ref: string) => { reads++; if (outage) throw outage; reading?.reached(); await reading?.open; return { issue: { ...issue(ref), owner, qualified_id: qualified, assignment_expires_on: expires } }; },
  } as unknown as Kata;
  const attention = createAttention({ harness: "pi", namespace: "pi", executable: "kata", platform: { pid: 7, env: shared }, httpTimeout: () => undefined, now: () => clock, kata,
    dropExpiry: async (_job, ref) => { if (racing) { racing = false; throw new OwnershipRefused("changed while its claim was held"); } sent.push(`drop-expiry ${ref}`); expires = undefined; },
    startFollows: () => follows,
    ...detached ? { detached: (_file: string, args: string[]) => { sent.push(`detached end ${args.at(-1)}`); } } : {},
    owned: async (_job, ref) => { if (outage ?? refusal) throw outage ?? refusal; if (gate) { reached(); await gate; } return { ...issue(ref), metadata, assignment_expires_on: expires }; }, delegateTeammates: () => [], log: error => { logged.push(String(error)); } });
  return {
    attention, sent, logged,
    enter: (id: string, refs: { ref?: string; hostRef?: string; parent?: string; hostCwd?: string } = {}) => attention.enter(JOB, { id, cwd: "/w", hostCwd: "/w", ...refs }, async () => refs.parent ? attention.startParent(JOB, refs.parent, "/w") : "skipped"),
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
    /** Holds the start call of `ref`. */
    holdStart(ref: string) {
      const open = Promise.withResolvers<void>(), first = Promise.withResolvers<void>();
      starts = { ref, reached: first.resolve, open: open.promise };
      return { reached: first.promise, release: open.resolve };
    },
    /** Settles when the end of `ref` is sent. */
    ended: (ref: string) => new Promise<void>(resolve => { onEnd = { ref, sent: resolve }; }),
    /** Every read meets an outage from now on. */
    fails: () => { outage = new KataError("Kata is down", { exit: 7 }); },
    /** Every start call times out from now on, while reads are answered. */
    hangs: () => { hanging = true; },
    /** Every ownership check refuses from now on: the ticket is no longer this session's. */
    refuses: () => { refusal = new OwnershipRefused("taken over"); },
    /** Every ownership check finds a subagent holding the ticket from now on. */
    holds: () => { refusal = new HoldRefused("held"); },
    /** Somebody else owns every ticket from now on. */
    reassigns: () => { owner = "somebody else"; },
    /** Every daemon look-up times out from now on. */
    losesDaemon: () => { unlocatable = true; },
    recovers: () => { outage = refusal = undefined; hanging = unlocatable = false; },
    reads: () => reads,
    /** Kata resolves every ref to `to` from now on. */
    resolves: (to: string) => { qualified = to; },
    /** Holds the next read of an issue. */
    holdShow() {
      const open = Promise.withResolvers<void>(), first = Promise.withResolvers<void>();
      reading = { reached: first.resolve, open: open.promise };
      return { reached: first.promise, release: open.resolve };
    },
    /** No claim gets a start from now on. */
    declines: () => { follows = false; },
    /** Another write lands on the ticket while the next expiry drop is under way. */
    races: () => { racing = true; },
    /** Every ticket carries a claim expiry until it is dropped. */
    expires: () => { expires = "2099-01-01T00:00:00Z"; },
    flags: (attention_msg: string | undefined, attention = "needs-human") => { metadata = { "work.attention": attention, ...attention_msg ? { "work.attention_msg": attention_msg } : {} }; },
    /** A retry, after which the clock passes the wait a failed one leaves. */
    retry: async () => { await attention.retry(JOB); clock += LIMITS.attentionRetryMs; },
    elapse: (ms: number) => { clock += ms; },
    end: () => attention.release()(JOB),
    /** A shutdown with no hand-over, as the core runs it: what comes before the queued end, then the end. */
    quit: () => { attention.detachStarted(); return attention.release()(JOB); },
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
  await next.retry();
  expect(next.sent).toEqual(["start p#claim"]);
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
  expect([...env.keys()]).toEqual(form === "attention is off" ? [] : ["KATA_ATTENTION_HOST"]);
  await fork.end();
  expect([...env.keys()]).toEqual([]);
});

/** The leads of one process: instances on one environment, and the folder its host marker names. */
function leads() {
  const env = new Map<string, string>(), shared = environment(env);
  return {
    lead: () => instance(env, [], false, shared),
    marked: () => { const marker = env.get("KATA_ATTENTION_HOST"); return marker === undefined ? undefined : JSON.parse(JSON.parse(marker).identity).cwd as string; },
  };
}
const at = (hostCwd: string) => ({ ref: "p#ref", hostRef: "p#ref", hostCwd });

test("the host marker two leads share is withdrawn by the end of the last one", async () => {
  const { lead, marked } = leads(), first = lead(), second = lead();
  await first.enter("a", at("/w")); await second.enter("b", at("/w"));
  await first.quit();
  expect(marked()).toBe("/w");
  await second.quit();
  expect(marked()).toBeUndefined();
});

test("the end of the lead that published last puts the marker of the latest one left back", async () => {
  const { lead, marked } = leads(), first = lead(), second = lead(), third = lead();
  await first.enter("a", at("/a")); await second.enter("b", at("/b")); await third.enter("c", at("/a"));
  // Of two with the same text, the one that ends is taken out, not the other's later place.
  await first.end();
  expect(marked()).toBe("/a");
  await third.end();
  expect(marked()).toBe("/b");
  await second.end();
  expect(marked()).toBeUndefined();
});

test("a lead whose start failed leaves no marker to put back", async () => {
  const { lead, marked } = leads(), first = lead(), failed = lead(), unlocated = lead(), last = lead();
  await first.enter("a", at("/a"));
  failed.hangs(); await failed.enter("b", at("/b"));
  unlocated.losesDaemon(); await unlocated.enter("c", at("/c"));
  await last.enter("d", at("/d"));
  await last.end();
  expect(marked()).toBe("/a");
  await first.end();
  expect(marked()).toBeUndefined();
});

test("a fork takes its source's place among the markers of its process", async () => {
  const { lead, marked } = leads(), other = lead(), source = lead(), fork = lead();
  await other.enter("a", at("/a"));
  await source.enter("s", at("/s"));
  fork.attention.takeOver(over(source.attention.handOver(true)));
  await fork.enter("f", at("/f"));
  await fork.end();
  expect(marked()).toBe("/a");
  await other.end();
  expect(marked()).toBeUndefined();
});

test("a session handed to a reloaded module stays among the markers there", async () => {
  const env = new Map<string, string>(), old = instance(env), shared = environment(env), next = instance(env, [], false, shared), other = instance(env, [], false, shared);
  const marked = () => JSON.parse(JSON.parse(env.get("KATA_ATTENTION_HOST")!).identity).cwd;
  await old.enter("s", at("/s"));
  next.attention.takeOver(over(old.attention.handOver(true)));
  await other.enter("o", at("/o"));
  await other.end();
  expect(marked()).toBe("/s");
  await next.end();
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

const started = { claim: (i: ReturnType<typeof instance>) => i.attention.startParent(JOB, "p#t", "/w"), "restored parent": (i: ReturnType<typeof instance>) => i.enter("s", { parent: "p#t" }), "KATA_REF": (i: ReturnType<typeof instance>) => i.enter("s", { ref: "p#t", hostRef: "p#t" }) };
/** An instance whose start of p#t, made as `form` does, met an outage. */
async function lost(form: keyof typeof started, env = new Map<string, string>(), detached = false) {
  const it = instance(env, [], detached);
  if (form === "claim") await it.enter("s");
  it.fails();
  await started[form](it);
  expect(it.sent).toEqual([]);
  it.recovers();
  return it;
}

for (const form of Object.keys(started) as (keyof typeof started)[]) test(`a ${form} start lost to an outage is made by the next retry, once`, async () => {
  const env = new Map<string, string>(), it = await lost(form, env);
  expect(it.attention.owed).toBe(true);
  await it.retry();
  await it.retry();
  expect([it.sent, it.attention.owed]).toEqual([["start p#t"], false]);
  expect([...env.keys()]).toEqual(form === "KATA_REF" ? ["KATA_ATTENTION_HOST"] : []);
});

test("an owed start passes to the next instance at a reload", async () => {
  const old = await lost("claim"), next = instance();
  next.attention.takeOver(over(old.attention.handOver(true)));
  await next.enter("s");
  await next.retry();
  expect(next.sent).toEqual(["start p#t"]);
});

test("a fork takes what is owed with what is attended", async () => {
  const source = await lost("claim"), fork = instance();
  fork.attention.takeOver(over(source.attention.handOver(true)));
  await fork.enter("f");
  await fork.retry();
  await fork.end();
  expect(fork.sent).toEqual(["start p#t", "end p#t"]);
});

for (const form of ["claim", "KATA_REF"] as const) test(`an owed ${form} start is dropped once the ticket is no longer this session's`, async () => {
  const it = await lost(form);
  it.refuses();
  await it.retry();
  it.recovers();
  await it.retry();
  expect([it.sent, it.attention.owed]).toEqual([[], false]);
});

for (const form of ["claim", "KATA_REF"] as const) for (const [flag, message, state, starts] of [
  ["stuck", undefined, "stuck", false],
  ["a person's question", "which one?", "needs-human", false],
  ["an ended session's flag", SESSION_ENDED, "needs-human", true],
  ["an expired claim's flag", CLAIM_EXPIRED, "needs-human", true],
] as const) test(`a retry of a ${form} start lost before its read ${starts && !(form === "claim" && message === SESSION_ENDED) ? "clears" : "leaves"} ${flag}`, async () => {
  const it = await lost(form);
  it.flags(message, state);
  await it.retry();
  // A claim whose read never answered leaves what a healthy claim would.
  const sends = starts && !(form === "claim" && message === SESSION_ENDED);
  expect([it.sent, it.attention.owed]).toEqual([sends ? ["start p#t"] : [], false]);
});

for (const form of ["claim", "KATA_REF"] as const) test(`an owed ${form} start outlasts an outage of four prompts`, async () => {
  const it = await lost(form);
  it.fails();
  for (let prompt = 0; prompt < 4; prompt++) await it.retry();
  expect(it.attention.owed).toBe(true);
  it.recovers();
  await it.retry();
  expect(it.sent).toEqual(["start p#t"]);
});

test("an outage costs a retry one read, whatever is owed", async () => {
  const it = await lost("claim");
  it.fails();
  await it.attention.startParent(JOB, "p#t", "/w");
  await it.attention.startParent(JOB, "p#u", "/w");
  const before = it.reads();
  await it.retry();
  expect(it.reads() - before).toBe(1);
});

for (const form of ["claim", "KATA_REF"] as const) test(`an owed ${form} start that Kata does not take is given up after the third retry`, async () => {
  const it = await lost(form);
  it.hangs();
  await it.retry(); await it.retry();
  expect(it.attention.owed).toBe(true);
  await it.retry();
  expect(it.attention.owed).toBe(false);
  expect(it.logged.filter(line => line.includes("given up"))).toHaveLength(1);
  it.recovers();
  await it.retry();
  expect(it.sent).toEqual([]);
});

const refs = { ref: "p#ref", hostRef: "p#ref" };

test("the late end of a quit session leaves the marker of the next one on the same ref", async () => {
  const env = new Map<string, string>(), old = instance(env), next = instance(env);
  await old.enter("s", refs);
  const held = old.hold(), ending = old.quit();
  await held.reached;
  await next.enter("n", refs);
  held.release(); await ending;
  expect([...env.keys()]).toEqual(["KATA_ATTENTION_HOST"]);
});

test("a session quit during its daemon look-up publishes no marker", async () => {
  const env = new Map<string, string>(), old = instance(env);
  const locate = old.holdLocate(), entering = old.enter("s", refs);
  await locate.reached;
  old.attention.detachStarted();
  locate.release(); await entering;
  expect([...env.keys()]).toEqual([]);
});

test("a session a queued bind makes after the quit publishes no marker", async () => {
  const env = new Map<string, string>(), old = instance(env);
  old.attention.detachStarted();
  await old.enter("s", refs);
  expect([...env.keys()]).toEqual([]);
});

test("the next instance's end waits for a start the last one still has in flight", async () => {
  const log: string[] = [], old = instance(new Map(), log), next = instance(new Map(), log);
  await old.enter("s");
  const held = old.holdStart("p#slow"), claiming = old.attention.startParent(JOB, "p#slow", "/w");
  await held.reached;
  await old.attention.startParent(JOB, "p#quick", "/w");
  next.attention.takeOver(over(old.attention.handOver(true)));
  // Both ends are under way once the quick one is sent: only the slow one may still be waiting.
  const quick = next.ended("p#quick"), ending = next.quit();
  await quick;
  held.release(); await claiming; await ending;
  expect(log).toEqual(["start p#quick", "end p#quick", "start p#slow", "end p#slow"]);
});

test("a quit while a retry is still reading sends neither a start nor an end", async () => {
  const it = await lost("claim", new Map(), true);
  const held = it.hold(), retrying = it.retry();
  await held.reached;
  const ending = it.quit();
  held.release(); await retrying; await ending;
  expect(it.sent).toEqual([]);
});

test("a quit while a retry's KATA_REF start is in flight ends it only after it", async () => {
  const it = await lost("KATA_REF", new Map(), true);
  const held = it.holdStart("p#t"), retrying = it.retry();
  await held.reached;
  it.attention.detachStarted();
  expect(it.sent).toEqual([]);
  held.release(); await retrying;
  await it.attention.release()(JOB);
  expect(it.sent).toEqual(["start p#t", "detached end p#t"]);
});

test("a quit stops a retry before its next owed start", async () => {
  const it = await lost("claim");
  it.fails();
  await it.attention.startParent(JOB, "p#u", "/w");
  it.recovers();
  const held = it.holdStart("p#t"), retrying = it.retry();
  await held.reached;
  it.attention.detachStarted();
  held.release(); await retrying;
  expect(it.sent).toEqual(["start p#t"]);
});

test("a start that times out ends the pass, and no pass follows it for a while", async () => {
  const it = await lost("claim");
  it.fails();
  await it.attention.startParent(JOB, "p#u", "/w");
  it.recovers(); it.hangs();
  const before = it.reads();
  await it.attention.retry(JOB);
  await it.attention.retry(JOB);
  it.elapse(LIMITS.attentionRetryMs - 1);
  await it.attention.retry(JOB);
  expect([it.reads() - before, it.attention.owed]).toEqual([1, false]);
  it.elapse(1);
  expect(it.attention.owed).toBe(true);
  await it.attention.retry(JOB);
  expect(it.reads() - before).toBe(2);
});

test("only retries count toward giving a start up", async () => {
  const it = await lost("claim");
  it.hangs();
  for (let claim = 0; claim < 4; claim++) await it.attention.startParent(JOB, "p#t", "/w");
  expect(it.attention.owed).toBe(true);
});

test("a start a subagent's hold refuses stays owed, uncounted", async () => {
  const it = await lost("claim");
  it.holds();
  for (let prompt = 0; prompt < 4; prompt++) await it.retry();
  it.recovers();
  await it.retry();
  expect(it.sent).toEqual(["start p#t"]);
});

test("a restored parent's owed start leaves an ended session's flag", async () => {
  const it = instance();
  it.fails();
  await it.enter("s", { parent: "p#t" });
  it.recovers();
  it.flags(SESSION_ENDED);
  await it.retry();
  expect([it.sent, it.attention.owed]).toEqual([[], false]);
});

test("a marker the last hand-over cut off is published by the next instance", async () => {
  const env = new Map<string, string>(), old = await lost("KATA_REF", env), next = instance(env);
  const locate = old.holdLocate(), retrying = old.retry();
  await locate.reached;
  next.attention.takeOver(over(old.attention.handOver(true)));
  locate.release(); await retrying;
  expect([...env.keys()]).toEqual([]);
  await next.enter("s", { ref: "p#t", hostRef: "p#t" });
  await next.retry();
  expect([...env.keys()]).toEqual(["KATA_ATTENTION_HOST"]);
});

test("a daemon look-up that fails is no refused start", async () => {
  const env = new Map<string, string>(), it = await lost("KATA_REF", env);
  it.losesDaemon();
  for (let prompt = 0; prompt < 4; prompt++) await it.retry();
  it.recovers();
  await it.retry();
  expect([...env.keys()]).toEqual(["KATA_ATTENTION_HOST"]);
});

test("a fork in which Kata's own hook writes KATA_REF drops the start the source owed", async () => {
  const source = await lost("KATA_REF"), fork = instance();
  fork.attention.takeOver(over(source.attention.handOver(true)));
  fork.attention.use("pi", true);
  await fork.enter("f", { ref: "p#t", hostRef: "p#t" });
  await fork.retry();
  expect([fork.sent, fork.attention.owed]).toEqual([[], false]);
});

test("an end reads the owner only after the start it waits for", async () => {
  const log: string[] = [], old = instance(new Map(), log), next = instance(new Map(), log);
  await old.enter("s");
  const held = old.holdStart("p#slow"), claiming = old.attention.startParent(JOB, "p#slow", "/w");
  await held.reached;
  await old.attention.startParent(JOB, "p#quick", "/w");
  next.attention.takeOver(over(old.attention.handOver(true)));
  const quick = next.ended("p#quick"), ending = next.quit();
  await quick;
  next.reassigns();
  held.release(); await claiming; await ending;
  expect(log).toEqual(["start p#quick", "end p#quick", "start p#slow"]);
});

test("a claim whose start Kata did not take clears a flag an ended session wrote since", async () => {
  const it = instance();
  await it.enter("s");
  it.hangs();
  await it.attention.startParent(JOB, "p#t", "/w");
  it.recovers();
  it.flags(SESSION_ENDED);
  await it.retry();
  expect(it.sent).toEqual(["start p#t"]);
});

test("a fork waits out the retry wait its source started", async () => {
  const source = await lost("claim"), fork = instance();
  source.hangs();
  await source.attention.retry(JOB);
  fork.attention.takeOver(over(source.attention.handOver(true)));
  await fork.enter("f");
  expect(fork.attention.owed).toBe(false);
  fork.elapse(LIMITS.attentionRetryMs);
  expect(fork.attention.owed).toBe(true);
});

test("a held ticket is read once, not at every plan entry", async () => {
  const it = await lost("claim");
  it.holds();
  const before = it.reads();
  await it.attention.retry(JOB);
  await it.attention.retry(JOB);
  expect(it.reads() - before).toBe(1);
});

test("a retried claim start drops the claim's expiry first", async () => {
  const it = instance();
  await it.enter("s");
  it.fails();
  it.attention.owe("p#t", "/w", true);
  it.recovers();
  it.expires();
  await it.retry();
  expect(it.sent).toEqual(["drop-expiry p#t", "start p#t"]);
});

/** An instance owing the start of a claim of p#t, which carries an expiry. */
async function claimedWithExpiry(detached = false) {
  const it = instance(new Map(), [], detached);
  await it.enter("s");
  it.attention.owe("p#t", "/w", true);
  it.expires();
  return it;
}

for (const [form, ref] of [["short", "ab12"], ["renamed", "old#ab12"]] as const) test(`a ${form} KATA_REF keeps its own start and host marker when Kata resolves it to another ref`, async () => {
  const env = new Map<string, string>(), it = instance(env);
  it.fails();
  await it.enter("s", { ref, hostRef: ref });
  it.recovers();
  it.resolves("demo#ab12");
  await it.retry();
  expect([it.sent, it.attention.owed]).toEqual([[`start ${ref}`], false]);
  expect([...env.keys()]).toEqual(["KATA_ATTENTION_HOST"]);
});

test("a claim's short id owed beside a start already made under the full ref sends no second start", async () => {
  const it = instance();
  await it.enter("s");
  it.attention.owe("t", "/w", true);
  await it.attention.startParent(JOB, "p#t", "/w");
  it.resolves("p#t");
  await it.retry();
  expect([it.sent, it.attention.owed]).toEqual([["start p#t"], false]);
});

test("a quit while a retry is reading a claim with an expiry leaves the expiry", async () => {
  const it = await claimedWithExpiry(true);
  const held = it.hold(), retrying = it.retry();
  await held.reached;
  const ending = it.quit();
  held.release(); await retrying; await ending;
  expect(it.sent).toEqual([]);
});

test("another write during the expiry drop leaves the claim's start owed", async () => {
  const it = await claimedWithExpiry();
  it.races();
  await it.retry();
  expect(it.attention.owed).toBe(true);
  await it.retry();
  expect(it.sent).toEqual(["drop-expiry p#t", "start p#t"]);
});

test("a debt another instance settled during the retry's read is skipped", async () => {
  const it = instance();
  await it.enter("s");
  it.attention.owe("t", "/w", true);
  it.resolves("p#t");
  const held = it.holdShow(), retrying = it.retry();
  await held.reached;
  it.attention.forget("t");
  held.release(); await retrying;
  expect([it.sent, it.attention.owed]).toEqual([[], false]);
});

for (const [form, settle, sent] of [
  ["already attended under its full ref", async it => { await it.attention.startParent(JOB, "p#t", "/w"); it.resolves("p#t"); it.attention.owe("t", "/w", true); }, ["start p#t", "drop-expiry p#t"]],
  ["no start follows", async it => { it.declines(); it.attention.owe("p#t", "/w", true); }, ["drop-expiry p#t"]],
] as [string, (it: ReturnType<typeof instance>) => Promise<void>, string[]][]) test(`an owed claim that is dropped as ${form} still loses its expiry`, async () => {
  const it = instance();
  await it.enter("s");
  await settle(it);
  it.expires();
  await it.retry();
  expect([it.sent, it.attention.owed]).toEqual([sent, false]);
});
