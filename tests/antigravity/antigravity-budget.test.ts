import { expect, spyOn, test } from "bun:test";
import { existsSync, rmSync, writeFileSync } from "node:fs";
import * as fsp from "node:fs/promises";
import { antigravityHost, writeTask, editTask, injected, firstTurn, shell } from "./antigravity-host";

// The Antigravity hook when Kata is slow or hangs: it answers agy within its budget and keeps its state consistent.

const { kata, ticketRef, conversation, written, planned, wrapKata, withKata, hung, lockOf, endHungWork } = antigravityHost();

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
