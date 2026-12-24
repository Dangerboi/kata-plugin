import { expect, test } from "bun:test";
import path from "node:path";
import { kataWrapper } from "../support/kata-wrapper";
import { antigravityHost, writeTask, injected, firstTurn, shell, later } from "./antigravity-host";

// What the Antigravity hook does about Kata's own contract hook: the notice when it is missing, and with KATA_ANTIGRAVITY_CONTRACT on, supplying what it does not.

const { scratch, ticketRef, conversation, written, spawning, wrapKata, withKata } = antigravityHost();

/** A `kata` that answers every `agent-hook` call with `stdout` and is the real one otherwise. */
function hookKata(name: string, stdout: string) {
  const wrapper = wrapKata(name);
  wrapper.answer("agent-hook*", stdout);
  return wrapper;
}
const hookReads = (wrapper: ReturnType<typeof kataWrapper>) => wrapper.kataCalls().filter(call => call.startsWith("agent-hook")).length;

const hookStatus = (contract: boolean) => JSON.stringify({ harnesses: [{ harness: "antigravity", configured: { contract } }] });
const MISSING = "contract hook is not set up for antigravity";
const INSTALL = "kata agent-hook install antigravity";
const expectMissing = (text: string) => { expect(text).toContain(MISSING); expect(text).toContain(INSTALL); };

test("the lead is told once, at its first event, that Kata's contract hook is missing, after the rest of the step", async () => {
  const missing = conversation();
  await withKata(hookKata("hook-missing", hookStatus(false)).path, async () => {
    // A resumed conversation has no SessionStart: the first event of any kind checks.
    await shell(missing, "echo hi").pre();
    const content = "- [ ] Count files\n";
    await written(missing, writeTask(missing, content), content, "Created file.");
    const first = injected(await firstTurn(missing));
    expect(first).toContain("Count files");
    expectMissing(first);
    expect(first).not.toContain("/kata status");
    expect(injected(await firstTurn(missing, 1))).not.toContain(MISSING);
  });
  const installed = conversation();
  await withKata(hookKata("hook-installed", hookStatus(true)).path, async () => {
    await installed.event("SessionStart");
    const content = "- [ ] Count files\n";
    await written(installed, writeTask(installed, content), content, "Created file.");
    expect(injected(await firstTurn(installed))).not.toContain(MISSING);
  });
});

test("Kata's hook installed without the contract counts as missing, and the notice names the install that adds it", async () => {
  const c = conversation();
  const attentionOnly = JSON.stringify({ harnesses: [{ harness: "antigravity", configured: { contract: false, attention_start: true, attention_end: false } }] });
  await withKata(hookKata("hook-attention-only", attentionOnly).path, async () => {
    await c.event("SessionStart");
    expectMissing(injected(await firstTurn(c)));
  });
});

test("a status Kata could not give is no missing hook and is read again later", async () => {
  const c = conversation();
  const broken = hookKata("hook-broken", "not json\n");
  await withKata(broken.path, async () => {
    await c.event("SessionStart");
    const content = "- [ ] Count files\n";
    await written(c, writeTask(c, content), content, "Created file.");
    expect(injected(await firstTurn(c))).not.toContain(MISSING);
    // Not read again at once, so a broken status costs one read a minute, not one per event.
    const reads = hookReads(broken);
    expect(reads).toBeGreaterThan(0);
    await firstTurn(c, 1);
    expect(hookReads(broken)).toBe(reads);
  });
  await withKata(hookKata("hook-missing-later", hookStatus(false)).path, () => later(120_000, async () => {
    await shell(c, "echo hi").pre();
    expectMissing(injected(await firstTurn(c, 2)));
  }));
});

test("a notice already given is not repeated after an idle gap", async () => {
  const c = conversation();
  await withKata(hookKata("hook-repeat-missing", hookStatus(false)).path, async () => {
    await c.event("SessionStart");
    expect(injected(await firstTurn(c))).toContain(MISSING);
    await later(11 * 60_000, async () => {
      await shell(c, "echo hi").pre();
      expect(injected(await firstTurn(c, 1))).not.toContain(MISSING);
    });
  });
});

test("a Kata that cannot be started is told to the lead at its first event, once", async () => {
  const c = conversation();
  await withKata(path.join(scratch, "no-such-kata"), async () => {
    await c.event("SessionStart");
    expect(injected(await firstTurn(c))).toContain("Kata cannot be started");
    expect(injected(await firstTurn(c, 1))).not.toContain("Kata cannot be started");
  });
});

test("a conversation resumed after a long idle reads Kata's hook again", async () => {
  const c = conversation();
  await withKata(hookKata("hook-resume-ok", hookStatus(true)).path, () => c.event("SessionStart"));
  await withKata(hookKata("hook-resume-gone", hookStatus(false)).path, async () => {
    // Soon after: the earlier read stands.
    expect(injected(await firstTurn(c))).not.toContain(MISSING);
    await later(11 * 60_000, async () => {
      await shell(c, "echo hi").pre();
      expect(injected(await firstTurn(c, 1))).toContain(MISSING);
    });
  });
});

// The switch that has the plugin supply what Kata's hook does not, with KATA_REF set for the attention it starts.
async function withSwitch<T>(ref: string, run: () => Promise<T>): Promise<T> {
  const saved = process.env.KATA_REF;
  process.env.KATA_ANTIGRAVITY_CONTRACT = "on";
  process.env.KATA_REF = ref;
  try { return await run(); } finally {
    delete process.env.KATA_ANTIGRAVITY_CONTRACT;
    if (saved === undefined) delete process.env.KATA_REF; else process.env.KATA_REF = saved;
  }
}
const statusOf = (contract: boolean, attention: boolean) => JSON.stringify({ harnesses: [{ harness: "antigravity", configured: { contract, attention_start: attention, attention_end: false } }] });
const attentionCalls = (wrapper: ReturnType<typeof kataWrapper>) => wrapper.kataCalls().filter(call => call.startsWith("agent-hook attention-native antigravity"));
// A phrase the contract holds once in every supported Kata.
const CONTRACT = "distinctive words";

test("with KATA_ANTIGRAVITY_CONTRACT on and no Kata hook, the lead's SessionStart carries the contract once and starts KATA_REF's attention, and a child gets neither", async () => {
  const ref = await ticketRef("Plugin-attended agy lead", { body: "Attended by the plugin." });
  const lead = conversation(), child = conversation(lead.id);
  const fake = hookKata("supply-none", statusOf(false, false));
  await withSwitch(ref, () => withKata(fake.path, async () => {
    expect(injected(await lead.event("SessionStart"))).toContain(CONTRACT);
    const first = injected(await firstTurn(lead));
    expect(first).not.toContain(CONTRACT);
    expect(first).not.toContain(MISSING);
    expect(await child.event("SessionStart")).toEqual({});
    expect(injected(await firstTurn(child))).not.toContain(CONTRACT);
  }));
  const calls = attentionCalls(fake);
  expect(calls).toHaveLength(1);
  expect(calls[0]).toStartWith(`agent-hook attention-native antigravity start --session ${lead.id} --ref ${ref}`);
});

test("with KATA_ANTIGRAVITY_CONTRACT on, a rootless child whose spawn bind was missed, a rootless child with nothing pending and a rootless lead get no contract or attention; the missing-hook line shows only where Kata's hook lacks it", async () => {
  const ref = await ticketRef("Unbound agy child", { body: "The bind never landed." });
  const lead = conversation();
  const fake = hookKata("supply-unbound", statusOf(false, false));
  await withSwitch(ref, () => withKata(fake.path, async () => {
    // The lead's spawn is pending and older than the wait when the rootless child starts.
    await spawning(lead, "Count files");
    const missed = conversation(lead.id, true);
    await later(4_000, async () => {
      expect(await missed.event("SessionStart")).toEqual({});
      expect(injected(await firstTurn(missed))).not.toContain(CONTRACT);
    });
    const idle = conversation(undefined, true);
    expect(await idle.event("SessionStart")).toEqual({});
    expect(injected(await firstTurn(idle))).not.toContain(CONTRACT);
    const rootless = conversation(undefined, true);
    expect(await rootless.event("SessionStart")).toEqual({});
    expect(injected(await firstTurn(rootless))).not.toContain(CONTRACT);
  }));
  expect(attentionCalls(fake)).toEqual([]);
});

test("with KATA_ANTIGRAVITY_CONTRACT on, a rootless lead is told of a missing Kata hook and not where Kata's hook supplies both", async () => {
  const ref = await ticketRef("Rootless agy lead", { body: "No rootConversationId." });
  const absent = hookKata("supply-rootless-none", statusOf(false, false));
  await withSwitch(ref, () => withKata(absent.path, async () => {
    const rootless = conversation(undefined, true);
    expect(await rootless.event("SessionStart")).toEqual({});
    const first = injected(await firstTurn(rootless));
    expect(first).not.toContain(CONTRACT);
    expect(first).toContain(MISSING);
  }));
  expect(attentionCalls(absent)).toEqual([]);
  const installed = hookKata("supply-rootless-full", statusOf(true, true));
  await withSwitch(ref, () => withKata(installed.path, async () => {
    const rootless = conversation(undefined, true);
    expect(await rootless.event("SessionStart")).toEqual({});
    const first = injected(await firstTurn(rootless));
    expect(first).not.toContain(CONTRACT);
    expect(first).not.toContain(MISSING);
  }));
  expect(attentionCalls(installed)).toEqual([]);
});

test("with KATA_ANTIGRAVITY_CONTRACT on, Kata's attention-only hook keeps attention and the plugin supplies the contract; an unclear status gets neither and is told", async () => {
  const ref = await ticketRef("Split agy lead", { body: "Attention by Kata's hook." });
  const split = conversation();
  const attentionOnly = hookKata("supply-split", statusOf(false, true));
  await withSwitch(ref, () => withKata(attentionOnly.path, async () => {
    expect(injected(await split.event("SessionStart"))).toContain(CONTRACT);
    expect(injected(await firstTurn(split))).not.toContain(MISSING);
  }));
  expect(attentionCalls(attentionOnly)).toEqual([]);
  const unclear = conversation();
  const broken = hookKata("supply-unclear", "not json\n");
  await withSwitch(ref, () => withKata(broken.path, async () => {
    expect(injected(await unclear.event("SessionStart"))).not.toContain(CONTRACT);
    const first = injected(await firstTurn(unclear));
    expect(first).not.toContain(CONTRACT);
    expect(first).toContain("it is unclear whether Kata's antigravity hook supplies the Kata contract");
    expect(first).toContain("it is unclear whether Kata's antigravity hook supplies session attention");
  }));
  expect(attentionCalls(broken)).toEqual([]);
  const full = conversation();
  const installed = hookKata("supply-full", statusOf(true, true));
  await withSwitch(ref, () => withKata(installed.path, async () => {
    expect(injected(await full.event("SessionStart"))).not.toContain(CONTRACT);
    const first = injected(await firstTurn(full));
    expect(first).not.toContain(CONTRACT);
    expect(first).not.toContain("it is unclear");
  }));
  expect(attentionCalls(installed)).toEqual([]);
  // An entry Kata no longer counts (written before Kata 0.27.0) is as unclear as an unreadable status.
  const stale = conversation();
  const outdated = hookKata("supply-outdated", JSON.stringify({ harnesses: [{ harness: "antigravity", configured: { contract: false, attention_start: false, attention_end: false }, user: { entries: [{ kind: "contract", event: "SessionStart" }, { kind: "attention", event: "SessionStart" }] } }] }));
  await withSwitch(ref, () => withKata(outdated.path, async () => {
    expect(injected(await stale.event("SessionStart"))).not.toContain(CONTRACT);
    expect(injected(await firstTurn(stale))).toContain("it is unclear whether Kata's antigravity hook supplies the Kata contract");
  }));
  expect(attentionCalls(outdated)).toEqual([]);
});

test("with KATA_ANTIGRAVITY_CONTRACT on, a Kata hook that has only an end entry reads as none for Antigravity, so the plugin starts the attention", async () => {
  const ref = await ticketRef("End-only agy lead", { body: "Only an end entry." });
  const lead = conversation();
  const fake = hookKata("supply-end-only", JSON.stringify({ harnesses: [{ harness: "antigravity", configured: { contract: false, attention_start: false, attention_end: true } }] }));
  await withSwitch(ref, () => withKata(fake.path, async () => {
    await lead.event("SessionStart");
  }));
  const calls = attentionCalls(fake);
  expect(calls).toHaveLength(1);
  expect(calls[0]).toStartWith(`agent-hook attention-native antigravity start --session ${lead.id} --ref ${ref}`);
});

test("with KATA_ANTIGRAVITY_CONTRACT on, a contract that failed at SessionStart is still due, and the switch turned off stops it", async () => {
  const ref = await ticketRef("Contract retry agy lead", { body: "The contract fails first." });
  const c = conversation();
  const failing = hookKata("supply-contract-fails", statusOf(false, false));
  failing.answer("agent-contract-hook*", "not json\n");
  await withSwitch(ref, () => withKata(failing.path, async () => {
    expect(injected(await c.event("SessionStart"))).toContain("quickstart --format contract");
  }));
  const working = hookKata("supply-contract-works", statusOf(false, false));
  await withKata(working.path, async () => {
    process.env.KATA_ANTIGRAVITY_CONTRACT = "off";
    try { expect(injected(await firstTurn(c))).not.toContain(CONTRACT); } finally { delete process.env.KATA_ANTIGRAVITY_CONTRACT; }
    expect(working.kataCalls().filter(call => call.startsWith("agent-contract-hook"))).toEqual([]);
  });
  await withSwitch(ref, () => withKata(working.path, async () => {
    expect(injected(await firstTurn(c, 1))).toContain(CONTRACT);
    expect(injected(await firstTurn(c, 2))).not.toContain(CONTRACT);
  }));
});
