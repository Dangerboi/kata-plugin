import { expect, spyOn, test } from "bun:test";
import { spawn } from "node:child_process";
import { chmodSync, existsSync, rmSync, writeFileSync } from "node:fs";
import * as fsp from "node:fs/promises";
import path from "node:path";
import { until } from "../support/kata-fixture";
import { antigravityHost, writeTask, editTask, injected, firstTurn, shell, plugin, type Conversation } from "./antigravity-host";
import { daemonUnavailable } from "../support/kata-errors";

// The Antigravity hook when Kata is slow or hangs: it answers agy within its budget and keeps its state consistent.

const { cwd, scratch, kata, close, childrenOf, planRef, ticketRef, conversation, written, planned, wrapKata, withKata, hung, lockOf, endHungWork, savedOf } = antigravityHost();

// The event's work holds its state lock until it has answered or been cut off: a lock still held when the answer comes means the budget's timer answered, a free one that the work did.
test("a Kata that never answers a ticket tick still gets an answer from the hook's own wait, and the lock is free once its work ends", async () => {
  const ref = await ticketRef("Hung ticket");
  const c = await planned(`- [ ] ${ref}: fix it\n`);
  const hold = hung("hung-show", "show");
  try {
    expect(await withKata(hold.path, () => editTask(c, { Target: "- [ ]", Replacement: "- [x]" }).pre())).toEqual({ decision: "ask" });
    expect(existsSync(lockOf(c))).toBe(false);
  } finally { hold.releaseCalls(); }
  expect(await endHungWork(hold, lockOf(c))).toBe(true);
}, 40_000);

test("the budget's own timer answers a PreToolUse ask, never {}, when nothing else has", async () => {
  const ref = await ticketRef("Budget ticket");
  const c = await planned(`- [ ] ${ref}: fix it\n`);
  const hold = hung("budget-show", "show");
  // The core's own wait for Kata is above the budget, so only the budget can end it.
  c.limit.budgetMs = 2_500;
  try {
    expect(await withKata(hold.path, () => editTask(c, { Target: "- [ ]", Replacement: "- [x]" }).pre())).toEqual({ decision: "ask" });
    expect(existsSync(lockOf(c))).toBe(true);
  } finally { hold.releaseCalls(); }
  expect(await endHungWork(hold, lockOf(c))).toBe(true);
}, 40_000);

test("an event the budget answered for saves nothing; one that answered for itself saves", async () => {
  const c = await planned("- [ ] Count files\n");
  c.limit.budgetMs = 1;
  // agy got `{}` at once; the work that built the step goes on to its end, and its step is not recorded as given.
  expect(await firstTurn(c)).toEqual({});
  c.limit.budgetMs = undefined;
  // The next event waits for that work's lock, then gives the step itself.
  expect(injected(await firstTurn(c, 1))).toContain("Count files");
  expect(await firstTurn(c, 2)).toEqual({});
  // The write's pass took every step: the record of it is cleared by a second save.
  expect(savedOf(c)).not.toHaveProperty("interrupted");
});

test("a lock that cannot be removed after the work answered does not turn its answer into a failure", async () => {
  const c = await planned("- [ ] Count files\n");
  const remove = spyOn(fsp, "rm").mockRejectedValue(Object.assign(new Error("busy"), { code: "EBUSY" }));
  const errors = spyOn(process.stderr, "write").mockImplementation(() => true);
  let answer: any;
  try { answer = await firstTurn(c); }
  finally { remove.mockRestore(); errors.mockRestore(); rmSync(lockOf(c), { recursive: true, force: true }); }
  expect(injected(answer)).toContain("Count files");
  expect(await firstTurn(c, 1)).toEqual({});
});

test("a queued core job that hangs past the budget does not hold the next event", async () => {
  const c = conversation();
  await c.event("SessionStart");
  const hold = hung("queued-create", "create");
  c.limit.budgetMs = 3_000;
  const content = "- [ ] Count files\n";
  try {
    // The mirror's `kata create` hangs: agy still gets its answer.
    await withKata(hold.path, async () => {
      writeFileSync(c.task, content);
      expect(await writeTask(c, content).post("Created file.")).toEqual({});
    });
  } finally { c.limit.budgetMs = undefined; hold.releaseCalls(); }
  await endHungWork(hold, lockOf(c));
  // The hung job was ended: the next event is not held by it and gives its step.
  expect(injected(await firstTurn(c))).toContain("is mirrored into Kata");
}, 40_000);

test("a bare-id claim whose pin outlasts its hook is told by the next tool hook of any command, once, at the lead's next invocation", async () => {
  const [first, second] = [await ticketRef("Late plan parent"), await ticketRef("Late bare claim")];
  await kata(["claim", first, "--json"]); await kata(["claim", second, "--json"]);
  const c = conversation();
  await c.event("SessionStart");
  const out = (text: string) => `Command exited with code 0.\n\nCommand output:\n${text}\n`;
  await shell(c, `kata claim ${first}`).post(out(`OK claim ${first}`));
  const content = "- [ ] Step under first\n";
  await written(c, writeTask(c, content), content, "Created file.");
  const next = async () => injected(await firstTurn(c, 1));
  const kataSlow = wrapKata("late-bare");
  kataSlow.slow(3200, ["show"]);
  const bare = second.split("#")[1]!;
  await withKata(kataSlow.path, () => shell(c, `kata claim ${bare}`).post(out(`OK claim ${bare}`)));
  kataSlow.slow(undefined);
  expect(await next()).not.toContain("still adds");
  await withKata(kataSlow.path, () => shell(c, "echo done").post(out("done")));
  const told = await next();
  expect(told).toContain(second);
  expect(told).toContain("still adds");
  await withKata(kataSlow.path, () => shell(c, "echo again").post(out("again")));
  expect(await next()).not.toContain("still adds");
});

// Writes `content` through a hook of its own that is killed at its create of the step `title`: `after` it landed, its answer held until then, or `before` it was sent, which it then never is.
async function killedWrite(c: Conversation, content: string, title: string, at: "before" | "after" = "after") {
  const counted = wrapKata(`killed-${c.id}`);
  const reached = path.join(scratch, `${c.id}-reached`), script = path.join(scratch, `${c.id}-held.sh`);
  writeFileSync(script, `#!/bin/sh
held() { : > "${reached}"; n=0; while [ $n -lt 200 ] && kill -0 $PPID 2>/dev/null; do sleep 0.2; n=$((n+1)); done; }
last=; for arg; do last=$arg; done
[ "${at}" = before ] && [ "$1" = create ] && [ "$last" = "${title}" ] && { held; exit 1; }
"${counted.path}" "$@"
code=$?
[ "${at}" = after ] && [ $code -eq 0 ] && [ "$1" = create ] && [ "$last" = "${title}" ] && held
exit $code
`);
  chmodSync(script, 0o755);
  writeFileSync(c.task, content);
  const hook = spawn(process.execPath, [path.join(plugin, "src/hook.ts")], { env: { ...process.env, KATA_EXECUTABLE: script }, stdio: ["pipe", "ignore", "ignore"] });
  const exited = new Promise(resolve => hook.on("close", resolve));
  try {
    hook.stdin.end(JSON.stringify({
      hookEventName: "PostToolUse", conversationId: c.id, rootConversationId: c.id, artifactDirectoryPath: c.brain, transcriptPath: c.transcriptPath, cwd, workspacePaths: [cwd], stepIdx: 2, error: "", result: "Created file.",
      toolCall: { id: "call_killed", name: "write_file", args: { ArtifactMetadata: { RequestFeedback: false, Summary: "Task checklist", UserFacing: true }, Content: content, Overwrite: true, Path: c.task } },
    }));
    await until(() => existsSync(reached) || hook.exitCode !== null || hook.signalCode !== null, 30_000);
    expect(existsSync(reached), "the hook ended before its create").toBe(true);
  } finally {
    hook.kill("SIGKILL");
    await exited;
  }
  counted.forgetCalls();
  return counted;
}
const stepsOf = async (c: Conversation) => (await childrenOf(c.id)).map(child => `${child.title} ${child.status}`).sort();

test.each([["[ ]", "Sort"], ["[x]", "Merge"]])("a step whose create landed in a killed hook, closed since, takes the list written again with it as %s", async (mark, verb) => {
  const c = await planned("- [ ] Count files\n");
  const content = `- [ ] Count files\n- [ ] ${verb} files\n`, again = `- [ ] Count files\n- ${mark} ${verb} files\n`;
  const counted = await killedWrite(c, content, `${verb} files`);
  await close(await planRef(c.id, `${verb} files`));
  counted.forgetCalls();
  await withKata(counted.path, () => written(c, writeTask(c, again), again, "Overwrote file."));
  expect(counted.kataCalls().filter(argv => /^(create|reopen|close)/.test(argv))).toEqual([]);
  expect(await stepsOf(c)).toEqual(["Count files open", `${verb} files closed`]);
}, 90_000);

test("a step a killed write added beside one an outage had left out is neither closed nor made again by the next write", async () => {
  const c = await planned("- [ ] Count files\n");
  const two = "- [ ] Count files\n- [ ] Sort files\n", three = `${two}- [ ] Sum files\n`;
  const down = wrapKata("outage-create");
  down.refuse("create *", daemonUnavailable());
  await withKata(down.path, () => written(c, writeTask(c, two), two, "Overwrote file."));
  expect(await stepsOf(c)).toEqual(["Count files open"]);
  // The write's own PreToolUse could not catch up: the killed hook is its PostToolUse.
  const counted = await killedWrite(c, three, "Sum files");
  await withKata(counted.path, () => written(c, writeTask(c, three), three, "Overwrote file."));
  expect(counted.kataCalls().filter(argv => /^(reopen|close)/.test(argv))).toEqual([]);
  expect(await stepsOf(c)).toEqual(["Count files open", "Sort files open", "Sum files open"]);
}, 90_000);

test("a step a killed write never sent, ticked [x] while Kata is out of reach, gets its issue once Kata is back", async () => {
  const c = await planned("- [ ] Count files\n");
  const content = "- [ ] Count files\n- [ ] Send files\n", ticked = "- [ ] Count files\n- [x] Send files\n";
  await killedWrite(c, content, "Send files", "before");
  const down = wrapKata("ticked-outage");
  down.refuse("*", daemonUnavailable());
  await withKata(down.path, () => written(c, writeTask(c, ticked), ticked, "Overwrote file."));
  await written(c, writeTask(c, ticked), ticked, "Overwrote file.");
  expect(await stepsOf(c)).toEqual(["Count files open", "Send files open"]);
}, 90_000);
