import { expect, test } from "bun:test";
import { handBackNotice } from "../../core/delegate-text";
import { slotKey, slotOf } from "../../core/inbox";
import { EVIDENCE, MESSAGE, notifyHas } from "../support/kata-fixture";
import { delegatesFixture } from "./delegates-fixture";
import { delegateKeys } from "../../core/model";
import { findingHelpers } from "./delegates-findings-helpers";

// The hand-back notice a settle leaves the lead: sending it, clearing it with the flag and label, and never emptying another sender's slot.
const DELEGATE = delegateKeys("omp");
const fixture = delegatesFixture();
const { run, cwd, kata, show, labels, fault, lead, LEAD, childRef, closeByDelegate, resume } = fixture;
const { withParent, runs } = findingHelpers(fixture);

// Kata after 0.24.0 has `kata notify --no-replace`; 0.24.0 refuses the flag.
let noReplace: Promise<boolean> | undefined;
const kataHasNoReplace = () => noReplace ??= notifyHas({ run, cwd }, "--no-replace");
async function handBackOverHeldRequest(name: string) {
  const a = lead(); const parent = await a.plan([`Build the ${name} widget`, "Lead step"]);
  const ref = await childRef(parent, `Build the ${name} widget`);
  await a.delegates.apply(a.started(name, `Build the ${name} widget`));
  await a.delegates.apply({ type: "ranTool", id: name });
  await kata(["notify", ref, "--to", `lead-actor/${LEAD}`, "--message", `held-request-${name}`, "--json"]);
  await a.delegates.apply({ type: "exited", id: name, outcome: "completed" });
  const view = await show(ref);
  return { ref, view, slot: await leadSlot(ref) };
}
// The message `to`'s request slot on an issue holds now, as Kata's inbox shows it ("" when the slot is empty).
async function slotText(ref: string, to: string): Promise<string> {
  const requests: { ref: string; message: string }[] = (await kata(["inbox", "--for", to, "--json"])).requests;
  return requests.find(r => ref.endsWith(r.ref))?.message ?? "";
}
const leadSlot = (ref: string) => slotText(ref, `lead-actor/${LEAD}`);
// A closed issue is not in the inbox: its slot is read from the metadata it is kept in.
const closedSlotText = async (ref: string, to: string) => slotOf((await show(ref)).issue.metadata[slotKey(to)])?.message ?? "";

test("a second delegate that exits without closing replaces the plugin's own earlier hand-back notice on the lead's slot", async () => {
  const text = "Build the hbtwice widget";
  const a = lead(); const parent = await a.plan([text, "Lead step"]);
  const ref = await childRef(parent, text);
  await a.delegates.apply(a.started("hbtwiceA", text));
  await a.delegates.apply({ type: "ranTool", id: "hbtwiceA" });
  await a.delegates.apply({ type: "exited", id: "hbtwiceA", outcome: "completed" });
  expect(await leadSlot(ref)).toContain("Subagent hbtwiceA completed without closing");
  await a.delegates.apply(a.started("hbtwiceB", text));
  await a.delegates.apply({ type: "ranTool", id: "hbtwiceB" });
  await a.delegates.apply({ type: "exited", id: "hbtwiceB", outcome: "completed" });
  expect(await leadSlot(ref)).toContain("Subagent hbtwiceB completed without closing");
});

test("a hand back leaves a request someone else left the lead on that issue where Kata can refuse to replace it, and replaces it where it cannot", async () => {
  const { view, slot } = await handBackOverHeldRequest("hbheld");
  expect(labels(view)).toContain("needs-review");
  expect(view.issue.metadata["work.attention"]).toBe("needs-human");
  const kept = await kataHasNoReplace();
  expect(slot).toEqual(kept ? "held-request-hbheld" : expect.stringContaining("Subagent hbheld completed without closing"));
});

const usageRefusal = { code: 2, stdout: "", stderr: JSON.stringify({ error: { kind: "usage", message: "unknown flag: --no-replace", exit_code: 2 } }) };
const heldAnswer = (message: string) => ({ code: 5, stdout: "", stderr: JSON.stringify({ error: { kind: "conflict", code: "notification_held", message: "the lead holds a request on this issue", exit_code: 5, data: { from: "someone", message } } }) });

test("a hand back after an old CLI refused --no-replace sends only the plain notify, and each hand back lands", async () => {
  const sent: string[][] = [];
  fault.rewrite = (args, out) => { if (args[0] !== "notify") return out; sent.push(args); return args.includes("--no-replace") ? { ...out, ...usageRefusal } : out; };
  const a = lead(); const parent = await a.plan(["Build the hbrem1 widget", "Build the hbrem2 widget", "Lead step"]);
  for (const name of ["hbrem1", "hbrem2"]) {
    const ref = await childRef(parent, `Build the ${name} widget`);
    await a.delegates.apply(a.started(name, `Build the ${name} widget`));
    await a.delegates.apply({ type: "ranTool", id: name });
    sent.length = 0;
    await a.delegates.apply({ type: "exited", id: name, outcome: "completed" });
    expect(sent.map(args => args.includes("--no-replace"))).toEqual(name === "hbrem1" ? [true, false] : [false]);
    expect(await leadSlot(ref)).toContain(`Subagent ${name} completed without closing`);
  }
});

test("a hand back after an old daemon refused --no-replace tries the flag again, and each hand back lands as a plain notify", async () => {
  const sent: string[][] = [];
  const refusal = { code: 3, stdout: JSON.stringify({ error: { code: "daemon_api_too_old", message: "notify --no-replace needs a newer daemon" } }), stderr: "" };
  fault.rewrite = (args, out) => { if (args[0] !== "notify") return out; sent.push(args); return args.includes("--no-replace") ? { ...out, ...refusal } : out; };
  const a = lead(); const parent = await a.plan(["Build the hbdrem1 widget", "Build the hbdrem2 widget", "Lead step"]);
  for (const name of ["hbdrem1", "hbdrem2"]) {
    const ref = await childRef(parent, `Build the ${name} widget`);
    await a.delegates.apply(a.started(name, `Build the ${name} widget`));
    await a.delegates.apply({ type: "ranTool", id: name });
    await a.delegates.apply({ type: "exited", id: name, outcome: "completed" });
    expect(await leadSlot(ref)).toContain(`Subagent ${name} completed without closing`);
  }
  expect(sent.map(args => args.includes("--no-replace"))).toEqual([true, false, true, false]);
});

test("a hand back whose --no-replace notify is held by someone else's request sends no second notify and still completes", async () => {
  const sent: string[][] = [];
  fault.rewrite = (args, out) => { if (args[0] !== "notify") return out; sent.push(args); return heldAnswer("a question"); };
  const text = "Build the hbconf widget";
  const a = lead(); const parent = await a.plan([text, "Lead step"]);
  const ref = await childRef(parent, text);
  await a.delegates.apply(a.started("hbconf", text));
  await a.delegates.apply({ type: "ranTool", id: "hbconf" });
  await a.delegates.apply({ type: "exited", id: "hbconf", outcome: "completed" });
  expect(sent.map(args => args.includes("--no-replace"))).toEqual([true]);
  const view = await show(ref);
  expect(labels(view)).toContain("needs-review");
  expect(view.issue.metadata[DELEGATE.subagent]).toBeUndefined();
  expect(view.issue.metadata.teammate).toBe(LEAD);
});

test("a hand back whose --no-replace notify is held by a hand-back notice sends the plain notify, which replaces it", async () => {
  const sent: string[][] = [];
  fault.rewrite = (args, out) => { if (args[0] !== "notify") return out; sent.push(args); return args.includes("--no-replace") ? heldAnswer(handBackNotice("earlier", "completed", "x-1")) : out; };
  const text = "Build the hbown widget";
  const a = lead(); const parent = await a.plan([text, "Lead step"]);
  const ref = await childRef(parent, text);
  await a.delegates.apply(a.started("hbown", text));
  await a.delegates.apply({ type: "ranTool", id: "hbown" });
  await a.delegates.apply({ type: "exited", id: "hbown", outcome: "completed" });
  expect(sent.map(args => args.includes("--no-replace"))).toEqual([true, false]);
  expect(await leadSlot(ref)).toContain("Subagent hbown completed without closing");
});

test("a follow-up on a handed-back issue clears the flag, its message, the label and the notify when the label write moves the revision", async () => {
  const a = lead(); const parent = await a.plan(["Build the hb1 widget", "Lead step"]);
  const ref = await childRef(parent, "Build the hb1 widget");
  await a.delegates.apply(a.started("hb1", "Build the hb1 widget"));
  await a.delegates.apply({ type: "ranTool", id: "hb1" });
  await a.delegates.apply({ type: "exited", id: "hb1", outcome: "completed" });
  expect((await show(ref)).issue.metadata["work.attention"]).toBe("needs-human");
  // Kata after 0.24 bumps the revision on a label write, and its output shows the revision it leaves.
  fault.rewrite = async (args, out) => {
    const at = args.indexOf("label");
    if (at < 0 || args[at + 1] !== "rm" || out.code !== 0) return out;
    const target = args[at + 2]!;
    await kata(["meta", "set", target, "test.bump", "1", "--json"]);
    const written = JSON.parse(out.stdout);
    return { ...out, stdout: JSON.stringify({ ...written, issue: { ...written.issue, revision: (await show(target)).issue.revision } }) };
  };
  await a.delegates.apply(a.started("hb1", "Build the hb1 widget"));
  await a.delegates.apply({ type: "ranTool", id: "hb1" });
  fault.rewrite = undefined;
  const view = await show(ref);
  expect(labels(view)).not.toContain("needs-review");
  expect(view.issue.metadata["work.attention"]).toBe("ok");
  expect(view.issue.metadata["work.attention_msg"]).toBeUndefined();
  expect(Object.keys(view.issue.metadata).filter(k => k.startsWith("notify."))).toEqual([]);
});

test("an issue the lead closes after a delegate handed it back loses the hand-back's flag, message and notify at the next todo call", async () => {
  const a = lead(); const parent = await a.plan(["Build the gamma2 widget", "Lead step"]);
  const ref = await childRef(parent, "Build the gamma2 widget");
  await a.delegates.apply(a.started("gamma2", "Build the gamma2 widget"));
  await a.delegates.apply({ type: "ranTool", id: "gamma2" });
  await a.delegates.apply({ type: "exited", id: "gamma2", outcome: "completed" });
  const handedBack = (await show(ref)).issue.metadata;
  expect(handedBack["work.attention"]).toBe("needs-human");
  expect(Object.keys(handedBack).filter(k => k.startsWith("notify."))).toHaveLength(1);
  await kata(["close", ref, "--done", "--message", MESSAGE, "--evidence", EVIDENCE[0], "--json"]);
  await a.view();
  const view = await show(ref);
  expect(view.issue.metadata).toMatchObject({ "todo.status": "completed", "work.attention": "ok", [DELEGATE.status]: "completed" });
  expect(view.issue.metadata["work.attention_msg"]).toBeUndefined();
  expect(view.issue.metadata[DELEGATE.subagent]).toBeUndefined();
  expect(Object.keys(view.issue.metadata).filter(k => k.startsWith("notify."))).toEqual([]);
});

test("the lead's own done on a handed-back item clears the hand-back's flag, message and notify in the same call", async () => {
  const a = lead(); const parent = await a.plan(["Build the gamma4 widget", "Lead step"]);
  const ref = await childRef(parent, "Build the gamma4 widget");
  await a.delegates.apply(a.started("gamma4", "Build the gamma4 widget"));
  await a.delegates.apply({ type: "ranTool", id: "gamma4" });
  await a.delegates.apply({ type: "exited", id: "gamma4", outcome: "completed" });
  expect(Object.keys((await show(ref)).issue.metadata).filter(k => k.startsWith("notify."))).toHaveLength(1);
  const done = await a.core.todo.apply(a.ctx, "done", { task: "Build the gamma4 widget", message: MESSAGE, evidence: EVIDENCE });
  expect(done.failed).toBeUndefined();
  const view = await show(ref);
  expect(view.issue.status).toBe("closed");
  expect(view.issue.metadata).toMatchObject({ "todo.status": "completed", "work.attention": "ok" });
  expect(view.issue.metadata["work.attention_msg"]).toBeUndefined();
  expect(Object.keys(view.issue.metadata).filter(k => k.startsWith("notify."))).toEqual([]);
  expect(labels(view)).not.toContain("needs-review");
});

test("a follow-up that runs no tool keeps the hand back's marks; one that works takes them off and an end without a close puts them back", async () => {
  const text = "Build the hb2 widget";
  const a = lead(); const parent = await a.plan([text, "Lead step"]);
  const ref = await childRef(parent, text);
  const marks = async () => { const view = await show(ref); return { review: labels(view).includes("needs-review"), notices: Object.keys(view.issue.metadata).filter(k => k.startsWith("notify.")).length, attention: view.issue.metadata["work.attention"] }; };
  const marked = { review: true, notices: 1, attention: "needs-human" };
  await a.delegates.apply(a.started("hb2", text));
  await a.delegates.apply({ type: "ranTool", id: "hb2" });
  await a.delegates.apply({ type: "exited", id: "hb2", outcome: "completed" });
  await a.delegates.apply(a.started("hb2", text));
  expect(await marks()).toEqual(marked);
  await a.delegates.apply({ type: "exited", id: "hb2", outcome: "completed" });
  expect(await marks()).toEqual(marked);
  // Told to leave the issue open, a run that had taken the marks off still puts them back.
  for (const prompt of [text, `${text}. Leave the Kata issue open.`]) {
    await a.delegates.apply(a.started("hb2", prompt));
    await a.delegates.apply({ type: "ranTool", id: "hb2" });
    expect(await marks()).toEqual({ review: false, notices: 0, attention: "ok" });
    await a.delegates.apply({ type: "exited", id: "hb2", outcome: "completed" });
    expect(await marks()).toEqual(marked);
  }
});

// Hand-back clears pass `--if-from <the sender the slot was read with>`: a slot another sender filled since survives.
// Kata 0.24.0 has no `kata notify --if-from`: the plugin falls back to the plain clear there, which empties any slot.
let ifFrom: Promise<boolean> | undefined;
const kataHasIfFrom = () => ifFrom ??= notifyHas({ run, cwd }, "--if-from");
// What a lead slot another sender filled before the clear holds afterwards.
const survivor = async (text: string) => (await kataHasIfFrom()) ? text : "";
// The clears one tidy sends: with --if-from, then on a Kata without the flag the plain clear after the refusal.
const clearFlags = async () => (await kataHasIfFrom()) ? [true] : [true, false];
const isClear = (args: string[]) => args[0] === "notify" && args.includes("--clear");
// Replaces the slot a clear is about to empty with another sender's request, once.
// A closed issue takes no notify, so there the other sender's slot is written as metadata.
function replaceBeforeClear(ref: string, closed = false) {
  const cleared: string[] = [];
  fault.holding = async args => {
    if (!isClear(args) || cleared.length) return;
    const to = args[args.indexOf("--to") + 1]!;
    cleared.push(to);
    if (closed) await kata(["meta", "set", ref, slotKey(to), JSON.stringify({ from: "mallory", message: "x" }), "--json"]);
    else await kata(["notify", ref, "--to", to, "--message", "x", "--json"], undefined, { KATA_AUTHOR: "mallory" });
  };
  return cleared;
}
async function handedBack(name: string) {
  const text = `Build the ${name} widget`;
  const a = lead(); const parent = await a.plan([text, "Lead step"]);
  const ref = await childRef(parent, text);
  await a.delegates.apply(a.started(name, text));
  await a.delegates.apply({ type: "ranTool", id: name });
  await a.delegates.apply({ type: "exited", id: name, outcome: "completed" });
  return { a, ref, text };
}

test("a follow-up's take-back leaves a lead slot another sender filled meanwhile", async () => {
  const { a, ref, text } = await handedBack("ifa");
  const cleared = replaceBeforeClear(ref);
  await a.delegates.apply(a.started("ifa", text));
  await a.delegates.apply({ type: "ranTool", id: "ifa" });
  expect(cleared).toEqual([`lead-actor/${LEAD}`]);
  expect(await slotText(ref, `lead-actor/${LEAD}`)).toBe(await survivor("x"));
});

test("the close tidy leaves a lead slot another sender filled meanwhile", async () => {
  const { a, ref } = await handedBack("ifb");
  const cleared = replaceBeforeClear(ref, true);
  await kata(["close", ref, "--done", "--message", MESSAGE, "--evidence", EVIDENCE[0], "--json"]);
  await a.view();
  expect(cleared).toEqual([`lead-actor/${LEAD}`]);
  expect(await closedSlotText(ref, `lead-actor/${LEAD}`)).toBe(await survivor("x"));
});

test("the exit note's reply slot clear leaves a slot another sender filled meanwhile", async () => {
  const a = await withParent(["Build the ifc widget"]);
  const ref = await childRef(a.parent, "Build the ifc widget");
  const cleared = replaceBeforeClear(ref);
  await runs(a, "ifc", "Build the ifc widget", { report: "Built ifc." });
  expect(cleared).toHaveLength(1);
  expect(await slotText(ref, cleared[0]!)).toBe(await survivor("x"));
});

test("the close tidy clears each hand-back notice with the sender its own slot holds", async () => {
  const { a, ref } = await handedBack("ifd");
  const sent: string[][] = [];
  await kata(["notify", ref, "--to", "bob/mate", "--message", handBackNotice("other", "completed", ref), "--json"], undefined, { KATA_AUTHOR: "mallory" });
  fault.holding = async args => { if (isClear(args)) sent.push(args); };
  await kata(["close", ref, "--done", "--message", MESSAGE, "--evidence", EVIDENCE[0], "--json"]);
  await a.view();
  const fromOf = (to: string) => { const args = sent.find(s => s[s.indexOf("--to") + 1] === to && s.includes("--if-from"))!; return args[args.indexOf("--if-from") + 1]; };
  if (await kataHasIfFrom()) {
    expect(fromOf(`lead-actor/${LEAD}`)).toBe("lead-actor");
    expect(fromOf("bob/mate")).toBe("mallory");
  } else {
    // After the first refusal the core sends only the plain clear, one per slot.
    expect(sent.filter(args => !args.includes("--if-from")).map(args => args[args.indexOf("--to") + 1]).sort()).toEqual([`lead-actor/${LEAD}`, "bob/mate"].sort());
  }
  expect(Object.keys((await show(ref)).issue.metadata).filter(k => k.startsWith("notify."))).toEqual([]);
});

test("a CLI that refuses --if-from gets the plain clear, and the next clear in that core sends only the plain clear", async () => {
  const sent: string[][] = [];
  fault.refuse = args => { if (!isClear(args)) return undefined; sent.push(args); return args.includes("--if-from") ? usageRefusal : undefined; };
  const a = lead(); const parent = await a.plan(["Build the iff1 widget", "Build the iff2 widget", "Lead step"]);
  const refs: string[] = [];
  for (const name of ["iff1", "iff2"]) {
    const ref = await childRef(parent, `Build the ${name} widget`); refs.push(ref);
    await a.delegates.apply(a.started(name, `Build the ${name} widget`));
    await a.delegates.apply({ type: "ranTool", id: name });
    await a.delegates.apply({ type: "exited", id: name, outcome: "completed" });
  }
  for (const [at, ref] of refs.entries()) {
    sent.length = 0;
    await kata(["close", ref, "--done", "--message", MESSAGE, "--evidence", EVIDENCE[0], "--json"]);
    await a.view();
    expect(sent.map(args => args.includes("--if-from"))).toEqual(at === 0 ? [true, false] : [false]);
    expect(Object.keys((await show(ref)).issue.metadata).filter(k => k.startsWith("notify."))).toEqual([]);
  }
});

test("an outage during the plain clear after an --if-from refusal latches nothing: the next settle asks with --if-from again", async () => {
  const { a, ref } = await handedBack("ifg");
  const sent: string[][] = [];
  fault.refuse = args => { if (!isClear(args)) return undefined; sent.push(args); return args.includes("--if-from") ? usageRefusal : undefined; };
  fault.unreachable = args => isClear(args) && !args.includes("--if-from");
  await kata(["close", ref, "--done", "--message", MESSAGE, "--evidence", EVIDENCE[0], "--json"]);
  await a.view().catch(() => {});
  expect(sent.map(args => args.includes("--if-from"))).toEqual([true, false]);
  fault.unreachable = undefined; sent.length = 0;
  await a.view();
  expect(sent.map(args => args.includes("--if-from"))).toEqual([true, false]);
  expect(Object.keys((await show(ref)).issue.metadata).filter(k => k.startsWith("notify."))).toEqual([]);
});

test("a daemon outage on a clear is no flag refusal: no plain clear, nothing latched, and the retry sends --if-from", async () => {
  const { a, ref } = await handedBack("ifh");
  const sent: string[][] = [];
  fault.unreachable = args => { if (!isClear(args)) return false; sent.push(args); return true; };
  await kata(["close", ref, "--done", "--message", MESSAGE, "--evidence", EVIDENCE[0], "--json"]);
  await a.view().catch(() => {});
  expect(sent.map(args => args.includes("--if-from"))).toEqual([true]);
  fault.unreachable = undefined; sent.length = 0;
  fault.holding = async args => { if (isClear(args)) sent.push(args); };
  await a.view();
  expect(sent.map(args => args.includes("--if-from"))).toEqual(await clearFlags());
  expect(Object.keys((await show(ref)).issue.metadata).filter(k => k.startsWith("notify."))).toEqual([]);
});

test("a slot with a blank sender is cleared with the plain clear", async () => {
  const { a, ref } = await handedBack("ifi");
  const [key] = Object.keys((await show(ref)).issue.metadata).filter(k => k.startsWith("notify."));
  await kata(["meta", "set", ref, key!, JSON.stringify({ from: "", message: handBackNotice("ifi", "completed", ref) }), "--json"]);
  const sent: string[][] = [];
  fault.holding = async args => { if (isClear(args)) sent.push(args); };
  await kata(["close", ref, "--done", "--message", MESSAGE, "--evidence", EVIDENCE[0], "--json"]);
  await a.view();
  expect(sent).toHaveLength(1);
  expect(sent[0]).not.toContain("--if-from");
  expect(Object.keys((await show(ref)).issue.metadata).filter(k => k.startsWith("notify."))).toEqual([]);
});

test("a slot already cleared before the close tidy's clear runs is no error, and the rest of the tidy and other recipients' slots stay as they were", async () => {
  const { a, ref } = await handedBack("ifj");
  await kata(["notify", ref, "--to", "carol/other", "--message", "a person's own request", "--json"], undefined, { KATA_AUTHOR: "mallory" });
  const emptied: string[] = [];
  fault.holding = async args => {
    if (!isClear(args) || !args.includes("--if-from") || emptied.length) return;
    emptied.push(args[args.indexOf("--to") + 1]!);
    await kata(["notify", ref, "--to", emptied[0]!, "--clear", "--json"]);
  };
  await kata(["close", ref, "--done", "--message", MESSAGE, "--evidence", EVIDENCE[0], "--json"]);
  await a.view();
  const view = await show(ref);
  expect(emptied).toEqual([`lead-actor/${LEAD}`]);
  expect(await closedSlotText(ref, `lead-actor/${LEAD}`)).toBe("");
  expect(await closedSlotText(ref, "carol/other")).toBe("a person's own request");
  expect(view.issue.metadata[DELEGATE.subagent]).toBeUndefined();
  expect(view.issue.metadata["todo.status"]).toBe("completed");
});

test("a slot another delegate of the same lead filled meanwhile is cleared: --if-from compares the actor alone", async () => {
  const { a, ref, text } = await handedBack("ifk");
  const cleared: string[] = [];
  // Same actor as the lead, another teammate: the sender Kata keeps is the actor.
  fault.holding = async args => {
    if (!isClear(args) || cleared.length) return;
    cleared.push(args[args.indexOf("--to") + 1]!);
    await kata(["notify", ref, "--to", cleared[0]!, "--message", "x", "--teammate", "mate-sibling", "--json"]);
  };
  await a.delegates.apply(a.started("ifk", text));
  await a.delegates.apply({ type: "ranTool", id: "ifk" });
  expect(cleared).toEqual([`lead-actor/${LEAD}`]);
  expect(await slotText(ref, `lead-actor/${LEAD}`)).toBe("");
});

test("a delegate's own core tidying a closed task of its plan clears the hand-back slot with --if-from too", async () => {
  const text = "Build the ifl widget";
  const a = lead(); const parent = await a.plan([text, "Lead step"]);
  const ref = await childRef(parent, text);
  await a.delegates.apply(a.started("ifl", text));
  const own = a.delegate("ifl");
  expect((await own.todo("init", { items: ["Ifl sub step"] })).failed).toBeUndefined();
  const sub = await childRef(ref, "Ifl sub step");
  await kata(["notify", sub, "--to", `lead-actor/${LEAD}`, "--message", handBackNotice("ifl", "completed", sub), "--json"]);
  await closeByDelegate(sub, "mate-ifl");
  const sent: string[][] = [];
  fault.holding = async args => { if (isClear(args)) sent.push(args); };
  await own.todo("view", {});
  expect(sent.map(args => args.includes("--if-from"))).toEqual(await clearFlags());
  expect(sent[0]![sent[0]!.indexOf("--if-from") + 1]).toBe("lead-actor");
  expect(Object.keys((await show(sub)).issue.metadata).filter(k => k.startsWith("notify."))).toEqual([]);
});

test("a resumed lead's new core asks with --if-from again once, after the earlier core fell back to the plain clear", async () => {
  const sent: string[][] = [];
  fault.refuse = args => { if (!isClear(args)) return undefined; sent.push(args); return args.includes("--if-from") ? usageRefusal : undefined; };
  const a = lead(); const parent = await a.plan(["Build the ifm1 widget", "Build the ifm2 widget", "Lead step"]);
  const refs: string[] = [];
  for (const name of ["ifm1", "ifm2"]) {
    const ref = await childRef(parent, `Build the ${name} widget`); refs.push(ref);
    await a.delegates.apply(a.started(name, `Build the ${name} widget`));
    await a.delegates.apply({ type: "ranTool", id: name });
    await a.delegates.apply({ type: "exited", id: name, outcome: "completed" });
  }
  await kata(["close", refs[0]!, "--done", "--message", MESSAGE, "--evidence", EVIDENCE[0], "--json"]);
  await a.view();
  expect(sent.map(args => args.includes("--if-from"))).toEqual([true, false]);
  sent.length = 0;
  const b = await resume(a);
  await kata(["close", refs[1]!, "--done", "--message", MESSAGE, "--evidence", EVIDENCE[0], "--json"]);
  await b.view();
  expect(sent.map(args => args.includes("--if-from"))).toEqual([true, false]);
  expect(Object.keys((await show(refs[1]!)).issue.metadata).filter(k => k.startsWith("notify."))).toEqual([]);
});
