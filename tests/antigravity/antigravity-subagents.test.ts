import { afterEach, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { internalFailure } from "../support/kata-errors";
import { leadClosesLine } from "../../core/delegate-text";
import { hostRunGone, processes, recordRun, type HostRun, type ProcessInfo } from "../../plugins/antigravity/core/node-host";
import { antigravityHost, DELEGATE, data, stop, COUNT_FILES, injected, firstTurn, teammateOf, shell, later, writeTask, type Conversation } from "./antigravity-host";

// Subagents under the Antigravity hook: binding a spawn to its plan item, resuming, handing back and the report of a child with no item.

const { kata, show, commentsOf, ticketRef, conversation, close, parentOf, planRef, planned, written, spawning, wrapKata, withKata } = antigravityHost();
const writtenTask = (lead: Conversation, content: string) => written(lead, writeTask(lead, content), content, "Updated file.");

test("a subagent is bound by its spawn result and hands back a closed assignment", async () => {
  const lead = await planned("- [ ] Count files\n");
  const ref = await planRef(lead.id, "Count files");
  const child = conversation(lead.id);
  // Core binds a spawn whose text quotes the item's title or names its ref, as on every host.
  await (await spawning(lead, COUNT_FILES)).bind(child);

  await child.event("SessionStart");
  expect(injected(await firstTurn(child))).toContain(ref);
  expect(teammateOf(await shell(child, `kata comment ${ref} --body counted`).pre())).toBeDefined();
  // A closed assignment still needs its final report handed back.
  await close(ref);
  // The core decides the `--body-stdin` switch; this is the one check that a report too long for an argument reaches Kata through the hook's exec.
  const text = `3 entries ${"r".repeat(50_000)}`;
  await child.tool("send_message", { Message: text, Recipient: lead.id }).post(`Message sent to "${lead.id}".`);
  await lead.event("Stop", stop(false));
  await child.event("Stop", stop());
  await lead.event("Stop", stop());
  expect((await commentsOf(ref)).some(body => body.includes(text))).toBe(true);
});

test("a child's next tool call retries a ticket assignment that failed at its start, though the child's own core never started the lead's session", async () => {
  const ref = await ticketRef("Retried ticket");
  const lead = await planned(`- [ ] ${ref}: count files\n`);
  const child = conversation(lead.id);
  const refusing = wrapKata("refuse-assign");
  refusing.refuse("meta set * antigravity.subagent_id*", internalFailure("Kata is busy"));
  try {
    await withKata(refusing.path, async () => {
      await (await spawning(lead, `Work "${ref}: count files" and report back.`)).bind(child);
      await child.event("SessionStart");
    });
  } finally { refusing.refuse(undefined); }
  expect((await show(ref)).issue.metadata[DELEGATE.subagent]).toBeUndefined();
  await shell(child, "ls").pre();
  expect((await show(ref)).issue.metadata[DELEGATE.subagent]).toBeDefined();
});

test("a start skipped for a reservation is not written after the child's own hook took the ticket and handed it back", async () => {
  const ref = await ticketRef("Skipped ticket");
  const lead = await planned(`- [ ] ${ref}: count files\n`);
  const child = conversation(lead.id);
  const status = async () => (await show(ref)).issue.metadata["todo.status"];
  const spawn = await spawning(lead, `Work "${ref}: count files" and report back.`);
  await writtenTask(lead, `- [/] ${ref}: count files\n`);
  expect(await status()).not.toBe("in_progress");
  const refusing = wrapKata("refuse-skipped-assign");
  refusing.refuse("meta set * antigravity.subagent_id*", internalFailure("Kata is busy"));
  try { await withKata(refusing.path, () => spawn.bind(child)); } finally { refusing.refuse(undefined); }
  await child.event("SessionStart");
  await shell(child, "ls").pre();
  expect((await show(ref)).issue.metadata[DELEGATE.subagent]).toBeDefined();
  await child.event("Stop", stop());
  await lead.event("Stop", stop());
  expect(await status()).toBe("pending");
  await writtenTask(lead, `- [/] ${ref}: count files\n\n`);
  expect(await status()).toBe("pending");
});

test("an untracked child uses its delegate record teammate", async () => {
  const lead = await planned("- [ ] Count files\n");
  const first = conversation(lead.id), second = conversation(lead.id);
  await (await spawning(lead, "Research the topic", "researcher")).bind(first);
  await (await spawning(lead, "Survey the code", "surveyor")).bind(second);
  const teammates = [await shell(first, "kata show X").pre(), await shell(first, "kata show Y").pre(), await shell(second, "kata show X").pre()].map(teammateOf);
  expect(teammates[0]).toBeDefined();
  expect(teammates[1]).toBe(teammates[0]);
  expect(teammates[2]).not.toBe(teammates[0]);
  // An untracked child is shown no assignment.
  expect(injected(await firstTurn(first))).not.toContain("Count files");
});

test("a bound child without rootConversationId reaches its delegate", async () => {
  const lead = await planned("- [ ] Count files\n");
  const ref = await planRef(lead.id, "Count files");
  const child = conversation(lead.id, true);
  await (await spawning(lead, 'Plan item "Count files": run ls')).bind(child);
  await child.event("SessionStart");
  expect(injected(await firstTurn(child))).toContain(ref);
  expect(teammateOf(await shell(child, `kata comment ${ref} --body counted`).pre())).toBeDefined();
  await close(ref);
  await child.tool("send_message", { Message: "3 entries", Recipient: lead.id }).post("Message sent.");
  await child.event("Stop", stop());
  await lead.event("Stop", stop());
  expect((await commentsOf(ref)).join("\n")).toContain("3 entries");
});

// An event of a child waits for the lead's PostToolUse to bind it; had it answered at once, nothing would route its command to the item.
// Resolves once the child's event has found the spawn unbound; `answer` is the event, begun after `waitingFor(child)`.
const WAITING = Symbol("still waiting");
const waitingFor = (child: Conversation) => new Promise<void>(resolve => { child.limit.spawnPending = resolve; });
const stillWaiting = async (answer: Promise<unknown>, found: Promise<void>) => { await found; return await Promise.race([answer, Promise.resolve(WAITING)]) === WAITING; };

test("a child event waits for the lead's pending spawn to bind its exact id", async () => {
  const lead = await planned("- [ ] Count files\n");
  const ref = await planRef(lead.id, "Count files");
  const child = conversation(lead.id);
  const spawn = await spawning(lead, 'Plan item "Count files": run ls');
  const found = waitingFor(child);
  const first = shell(child, `kata comment ${ref} --body counted`).pre();
  expect(await stillWaiting(first, found)).toBe(true);
  await spawn.bind(child);
  expect(teammateOf(await first)).toBeDefined();
  expect(injected(await firstTurn(child))).toContain(ref);
});

test("a rootless lead binds its pending spawn without waiting on itself", async () => {
  const lead = await planned("- [ ] Count files\n", true);
  const ref = await planRef(lead.id, "Count files");
  const child = conversation(lead.id, true);
  const spawn = await spawning(lead, 'Plan item "Count files": run ls');
  expect(await spawn.bind(child)).toEqual({});
  expect(injected(await firstTurn(child))).toContain(ref);
});

test("a rootless child waits for a pending spawn and routes its first command", async () => {
  // With no spawn pending, an unrelated rootless conversation is answered at once.
  const unrelated = conversation(undefined, true);
  expect(await shell(unrelated, "echo hi").pre()).toEqual({ decision: "ask" });

  const lead = await planned("- [ ] Count files\n");
  const ref = await planRef(lead.id, "Count files");
  const child = conversation(lead.id, true);
  const spawn = await spawning(lead, 'Plan item "Count files": run ls');
  const found = waitingFor(child);
  const first = shell(child, `kata comment ${ref} --body counted`).pre();
  expect(await stillWaiting(first, found)).toBe(true);
  await spawn.bind(child);
  expect(teammateOf(await first)).toBeDefined();
  expect(injected(await firstTurn(child))).toContain(ref);
});

// Its next turn (PreInvocation) and its next tool call (PreToolUse) each resume it on their own.
test("a subagent resumes its item on its next turn or tool call, its attention flags cleared, and its final report hands it back", async () => {
  for (const wake of ["turn", "tool"] as const) {
    const lead = await planned("- [ ] Count files\n");
    const ref = await planRef(lead.id, "Count files");
    const child = conversation(lead.id);
    await (await spawning(lead, COUNT_FILES)).bind(child);
    await child.event("SessionStart");
    await firstTurn(child);
    // A run that used a tool is handed back for review, with its item flagged while it waits; one that never did only frees it.
    const reviewed = wake === "tool";
    if (reviewed) await shell(child, "ls").pre();
    const metadata = async () => (await show(ref)).issue.metadata;
    // The child asks for guidance and goes idle; the lead's turn ends before it answers.
    await child.tool("send_message", { Message: "Which folder should I count?", Recipient: lead.id }).post(`Message sent to "${lead.id}".`);
    await child.event("Stop", stop());
    await lead.event("Stop", stop(false));
    if (reviewed) expect((await metadata())["work.attention"]).toBe("needs-human");
    // The lead's answer wakes the child: its next turn and tool call resume the item.
    if (wake === "turn") await firstTurn(child, 1);
    else expect(await shell(child, "ls").pre()).toEqual({ decision: "ask" });
    if (reviewed) {
      const working = await metadata();
      expect(working["work.attention"]).toBe("ok");
      expect(working["work.attention_msg"]).toBeUndefined();
      expect(working["todo.status"]).toBe("in_progress");
      expect(working[DELEGATE.subagent]).toBeDefined();
    }
    await child.tool("send_message", { Message: "3 entries", Recipient: lead.id }).post(`Message sent to "${lead.id}".`);
    await child.event("Stop", stop());
    await lead.event("Stop", stop());
    if (reviewed) expect((await metadata())["work.attention"]).toBe("needs-human");
    const comments = (await commentsOf(ref)).join("\n");
    expect(comments).toContain("3 entries");
    // The question was its first report: posted once when the item went back, not again with the final one.
    expect(comments.split("Which folder should I count?")).toHaveLength(2);
  }
});

test("two subagents started in parallel each bind to their own item", async () => {
  const lead = await planned("- [ ] Alpha\n- [ ] Beta\n");
  const alphaRef = await planRef(lead.id, "Alpha"), betaRef = await planRef(lead.id, "Beta");
  const alpha = conversation(lead.id), beta = conversation(lead.id);
  const first = await spawning(lead, "Run: echo alpha for \"Alpha\"\nReturn the exact output of the command.", "Alpha Runner");
  const second = await spawning(lead, "Run: echo beta for \"Beta\"\nReturn the exact output of the command.", "Beta Runner");
  await first.bind(alpha);
  await second.bind(beta);
  const [forAlpha, forBeta] = [injected(await firstTurn(alpha)), injected(await firstTurn(beta))];
  expect(forAlpha).toContain(alphaRef);
  expect(forAlpha).not.toContain(betaRef);
  expect(forBeta).toContain(betaRef);
  expect(forBeta).not.toContain(alphaRef);
});

test("a pending spawn refuses a second subagent for the same item, also past a child's wait for its bind", async () => {
  const lead = await planned("- [ ] Alpha\n");
  const ref = await planRef(lead.id, "Alpha");
  const alpha = conversation(lead.id);
  const first = await spawning(lead, 'Run "Alpha"', "First");
  const refusedAs = async (role: string) => {
    const refused = await lead.tool("invoke_subagent", { Prompt: 'Run "Alpha"', Role: role, TypeName: "self" }).pre() as { decision: string; reason: string };
    expect(refused.decision).toBe("deny");
    expect(refused.reason).toContain(ref);
    expect(refused.reason).toContain("already delegated");
  };
  await refusedAs("Second");
  await later(4_000, () => refusedAs("Third"));
  await first.bind(alpha);
  expect(injected(await firstTurn(alpha))).toContain(ref);
});

// Each event is a process of its own: the task.md gate reads the reservation the spawn's event saved.
test("a task.md that closes an item a spawn has only reserved is refused, and one that starts it is let through", async () => {
  const lead = await planned("- [ ] Alpha\n");
  const ref = await planRef(lead.id, "Alpha");
  await spawning(lead, 'Run "Alpha"', "First");
  const refused = await writeTask(lead, "- [x] Alpha\n").pre() as { decision: string; reason: string };
  expect(refused.decision).toBe("deny");
  expect(refused.reason).toContain(`A subagent is being started on "Alpha" (${ref}).`);
  expect(await writeTask(lead, "- [/] Alpha\n").pre()).toEqual({ decision: "ask" });
});

test("a spawn that never reports stops reserving its item after a minute", async () => {
  const lead = await planned("- [ ] Alpha\n");
  await spawning(lead, 'Run "Alpha"', "First");
  // The core's clock is the system's, a minute on.
  const now = Date.now;
  Date.now = () => now() + 61_000;
  try { await spawning(lead, 'Run "Alpha"', "Second"); } finally { Date.now = now; }
});

test("a task.md step on an item another session holds is refused with the command that frees it", async () => {
  const lead = await planned("- [ ] Alpha\n");
  const ref = await planRef(lead.id, "Alpha");
  await kata(["meta", "set", ref, "todo.session", "dead-session", "--json"]);
  const refused = await writeTask(lead, "- [/] Alpha\n").pre() as { decision: string; reason: string };
  expect(refused.decision).toBe("deny");
  expect(refused.reason).toContain(`kata meta unset ${ref} todo.session`);
});

test("a spawn agy never ran stops reserving its item at the lead's next turn or stop", async () => {
  const lead = await planned("- [ ] Alpha\n");
  await spawning(lead, 'Run "Alpha"', "First");
  await firstTurn(lead, 1);
  await spawning(lead, 'Run "Alpha"', "Second");
  await lead.event("Stop", stop());
  await spawning(lead, 'Run "Alpha"', "Third");
});

test("a subagent that names no plan item runs untracked, and one whose result does not parse is left alone", async () => {
  const lead = await planned("- [ ] Count files\n");
  // The capture's own prompt names the item without quotes: core does not bind it either.
  const loose = conversation(lead.id);
  await (await spawning(lead, "Plan item Count files: run ls and report how many entries there are.")).bind(loose);
  expect(injected(await firstTurn(loose))).not.toContain("Count files");

  // A result with no conversation id, or no JSON at all, gives no child: the item is not bound either.
  const unparsed = [`Created the following subagent:\n{ "logAbsoluteUri": "file:///x" }`, "Created the following subagent:\nnot json"];
  for (const result of unparsed) {
    const call = lead.tool("invoke_subagent", { Prompt: "Plan item Count files", Role: "Counter", TypeName: "self" });
    expect(await call.pre()).toEqual({ decision: "ask" });
    expect(await call.post(result)).toEqual({});
  }
  const stray = conversation(lead.id);
  expect(injected(await firstTurn(stray))).not.toContain("Count files");
});

test("an untracked child's final report lands on the plan parent from its own Stop, with no retry from the lead's next event", async () => {
  const debugFile = path.join(data, "debug.log");
  process.env.KATA_ANTIGRAVITY_DEBUG = debugFile;
  try {
    const lead = await planned("- [ ] Count files\n");
    const parent = (await parentOf(lead.id))!;
    const child = conversation(lead.id);
    await (await spawning(lead, "Run: echo alpha", "Alpha Runner")).bind(child);
    await child.event("SessionStart");
    await child.tool("send_message", { Message: "alpha printed", Recipient: lead.id }).post(`Message sent to "${lead.id}".`);
    await child.event("Stop", stop());
    expect((await commentsOf(parent)).join("\n")).toContain("alpha printed");
    expect(existsSync(debugFile) ? readFileSync(debugFile, "utf8") : "").not.toContain("no plan parent");
  } finally { delete process.env.KATA_ANTIGRAVITY_DEBUG; }
});

// The hooks' process lookups, faked: each runs under `sh` under the agy process `pid`, and only the agy processes in `alive` are running.
const realProcesses = { ...processes };
afterEach(() => { Object.assign(processes, realProcesses); });
function underAgy(pid: number | null, { alive = pid ? [pid] : [], host = "here", start = "1" }: { alive?: number[]; host?: string; start?: string } = {}) {
  const rows: Record<number, ProcessInfo> = { 90: { ppid: pid ?? 1, command: "sh", start: "1" } };
  for (const each of alive) rows[each] = { ppid: 1, command: "agy", start };
  Object.assign(processes, { platform: "linux", hostname: () => host, parent: () => 90, table: () => (id: number) => rows[id], alive: (id: number) => id in rows });
}
/** A lead whose subagent holds "Count files", started under agy process 500. */
async function heldByChild() {
  underAgy(500);
  const lead = await planned("- [ ] Count files\n");
  const ref = await planRef(lead.id, "Count files");
  const child = conversation(lead.id);
  await (await spawning(lead, COUNT_FILES)).bind(child);
  await firstTurn(child);
  // A run that used a tool is handed back for review; one that never did only frees its item.
  await shell(child, "ls").pre();
  const holder = async () => (await show(ref)).issue.metadata[DELEGATE.subagent];
  expect(await holder()).toBeDefined();
  return { lead, child, ref, holder };
}

test("the item of a subagent of an agy process that was killed is handed back at the lead's next invocation", async () => {
  const { lead, ref } = await heldByChild();
  underAgy(600);
  await firstTurn(lead);
  const { issue, labels } = await show(ref);
  expect(issue.metadata[DELEGATE.subagent]).toBeUndefined();
  expect(labels.map((l: { label: string }) => l.label)).toContain("needs-review");
  expect(await lead.tool("invoke_subagent", { Prompt: COUNT_FILES, Role: "Again", TypeName: "self" }).pre()).toEqual({ decision: "ask" });
});

test("a run is gone once its agy process ended or its pid names a later one, and is not judged without a pid or from another machine", () => {
  const recorded = (pid: number | null, host = "here") => {
    underAgy(pid, { host });
    const state: { runs?: Record<string, HostRun> } = {};
    recordRun(state, "child", "agy");
    return state.runs?.child;
  };
  const run = recorded(500)!, elsewhere = recorded(500, "other")!;
  expect(recorded(null)).toBeUndefined();
  underAgy(600);
  expect(hostRunGone(run)).toBe(true);
  expect(hostRunGone(elsewhere)).toBe(false);
  underAgy(500, { start: "9" });
  expect(hostRunGone(run)).toBe(true);
  underAgy(600, { alive: [500, 600] });
  expect(hostRunGone(run)).toBe(false);
});

test("an item of a dead process's subagent that never used a tool is only freed", async () => {
  underAgy(500);
  const lead = await planned("- [ ] Count files\n");
  const ref = await planRef(lead.id, "Count files");
  const child = conversation(lead.id);
  await (await spawning(lead, COUNT_FILES)).bind(child);
  await firstTurn(child);
  underAgy(600);
  await firstTurn(lead);
  const { issue, labels } = await show(ref);
  expect(issue.metadata[DELEGATE.subagent]).toBeUndefined();
  expect(labels.map((l: { label: string }) => l.label)).not.toContain("needs-review");
});

test("a finished subagent leaves no run record", async () => {
  const { lead, child, ref } = await heldByChild();
  await close(ref);
  await child.event("Stop", stop());
  await lead.event("Stop", stop());
  expect(JSON.parse(readFileSync(path.join(data, `${lead.id}.json`), "utf8")).runs ?? {}).toEqual({});
});

test("a spawn frees the item of a dead process's subagent it asks for", async () => {
  const { lead, holder } = await heldByChild();
  underAgy(600);
  expect(await lead.tool("invoke_subagent", { Prompt: COUNT_FILES, Role: "Again", TypeName: "self" }).pre()).toEqual({ decision: "ask" });
  expect(await holder()).toBeUndefined();
});

test("an item stays with its subagent while its agy process lives", async () => {
  const { lead, holder } = await heldByChild();
  underAgy(600, { alive: [500, 600] });
  await firstTurn(lead);
  expect(await holder()).toBeDefined();
  expect((await lead.tool("invoke_subagent", { Prompt: COUNT_FILES, Role: "Again", TypeName: "self" }).pre() as { decision: string }).decision).toBe("deny");
});

test("a subagent is judged by the agy process its latest event ran under", async () => {
  const { lead, child, holder } = await heldByChild();
  underAgy(600);
  await firstTurn(child);
  await firstTurn(lead);
  expect(await holder()).toBeDefined();
});

for (const work of ["a ticket", "a plan task"] as const) test(`a subagent on ${work} ${work === "a ticket" ? "is denied" : "is let through"} a shell close of it`, async () => {
  const lead = await planned("- [ ] Count files\n");
  const ref = work === "a ticket" ? await ticketRef("Lead's ticket") : await planRef(lead.id, "Count files");
  const child = conversation(lead.id);
  await (await spawning(lead, work === "a ticket" ? `task: ${ref}` : COUNT_FILES)).bind(child);
  await child.event("SessionStart");
  expect(injected(await firstTurn(child))).toContain(ref);
  const answer = await shell(child, `kata close ${ref} --done --message 'It is all done and verified by a test run' --test 'bun test'`).pre();
  if (work === "a ticket") expect(answer).toEqual({ decision: "deny", reason: leadClosesLine(ref) });
  else {
    expect(answer).toMatchObject({ decision: "ask" });
    expect(teammateOf(answer)).toBeDefined();
  }
  expect((await show(ref)).issue.status).toBe("open");
});
