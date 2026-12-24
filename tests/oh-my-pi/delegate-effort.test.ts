import { expect, test } from "bun:test";
import { v2Fixture } from "./v2-fixture";
import { setPluginSettings } from "./omp-host";

const { host, down, kata, show } = v2Fixture();
const textOf = (result: any) => (result?.content ?? []).map((part: any) => part.text).join("\n");

async function lead(effort: string | undefined, options: Parameters<typeof host>[0] = {}, items = ["Implement gadget", "Write gadget docs"]) {
  setPluginSettings(() => effort ? { delegateEffort: effort } : {});
  const app = host({ enableEffort: true, ...options }); await app.event("session_start"); await app.init(items);
  return app;
}
const view = async (app: Awaited<ReturnType<typeof lead>>) => JSON.stringify(await app.event("tool_result", { toolName: "todo", isError: false, content: [], details: { op: "view", phases: [] } })) ?? "";
const spawn = (app: Awaited<ReturnType<typeof lead>>, id: string, input: unknown) => app.event("tool_call", { toolName: "task", toolCallId: id, input }) as Promise<any>;
const asyncResult = (app: Awaited<ReturnType<typeof lead>>, id: string, input: unknown, progress: unknown[]) =>
  app.event("tool_result", { toolName: "task", toolCallId: id, isError: false, input, content: [{ type: "text", text: "started" }], details: { async: { jobIds: progress.map((p: any) => p.id) }, progress } });

test("delegateEffort gives each bound spawn of a batch an effort, keeps one the call set, and leaves an untracked spawn alone", async () => {
  const app = await lead("hi");
  const result = await spawn(app, "effort-batch", { context: "c", tasks: [
    { name: "A", task: 'Finish "Implement gadget"' }, { name: "B", task: 'Finish "Write gadget docs"', effort: "lo" }, { name: "C", task: "Look around the repo" },
  ] });
  expect(result.input.tasks.map((t: any) => t.effort)).toEqual(["hi", "lo", undefined]);
  expect(result.input.context).toBe("c");
});

test("a single bound spawn gets the effort on the call itself", async () => {
  const app = await lead("med");
  expect((await spawn(app, "effort-single", { name: "A", task: 'Finish "Implement gadget"' })).input).toMatchObject({ name: "A", effort: "med" });
});

test("a Kata task line counts as bound only when its delegate will get an item", async () => {
  const app = await lead("lo");
  expect((await spawn(app, "effort-marker", { name: "A", task: "Do it\nKata task: Brand new work" })).input.effort).toBe("lo");
  // The item is held by the first call's spawn, so the second runs untracked with it as context.
  await spawn(app, "effort-holder", { name: "H", task: 'Finish "Implement gadget"' });
  expect(await spawn(app, "effort-taken", { name: "T", task: "Do it\nKata task: Implement gadget" })).toBeUndefined();
  expect(await spawn(app, "effort-untracked-line", { name: "U", task: "Do it\nKata: untracked\nKata task: Never bound" })).toBeUndefined();
});

test("a Kata task line naming an item parked on its PR is not bound", async () => {
  const app = host({ enableEffort: true }); setPluginSettings(() => ({ delegateEffort: "lo" })); await app.event("session_start");
  const parent = await app.init(["Parked item", "Other item"]);
  const child = (await show(parent)).children.find((c: any) => c.title === "Parked item").short_id;
  await kata(["meta", "set", child, "work.pr_url", "https://github.com/o/r/pull/9", "--json"]);
  const done = await app.call({ op: "done", task: "Parked item" });
  expect(done.isError, done.content[0]?.text).toBeUndefined();
  expect(await spawn(app, "effort-parked", { name: "P", task: "Do it\nKata task: Parked item" })).toBeUndefined();
});

test("a Kata task line naming an item an earlier spawn of the same call names is not bound", async () => {
  const app = await lead("lo");
  const result = await spawn(app, "effort-same-call", { tasks: [{ name: "First", task: 'Finish "Implement gadget"' }, { name: "Second", task: "Do it\nKata task: Implement gadget" }] });
  expect(result.input.tasks.map((t: any) => t.effort)).toEqual(["lo", undefined]);
});

test("nothing changes with the setting off", async () => {
  const app = await lead(undefined);
  expect(await spawn(app, "effort-off", { name: "A", task: 'Finish "Implement gadget"' })).toBeUndefined();
});

test("with omp's Per-Task Effort off the input stays and the lead is told once", async () => {
  const app = await lead("hi", { enableEffort: false });
  expect(await spawn(app, "effort-gone-1", { name: "A", task: 'Finish "Implement gadget"' })).toBeUndefined();
  expect(await spawn(app, "effort-gone-2", { name: "B", task: 'Finish "Write gadget docs"' })).toBeUndefined();
  expect((await view(app)).split("task.enableEffort").length - 1).toBe(1);
});

test("when omp's setting cannot be read the call runs unchanged, without a throw or a notice", async () => {
  for (const enableEffort of [undefined, "throws" as const]) {
    const app = await lead("hi", { enableEffort });
    expect(await spawn(app, `effort-unknown-${enableEffort}`, { name: "A", task: 'Finish "Implement gadget"' })).toBeUndefined();
    expect(await view(app)).not.toContain("task.enableEffort");
  }
});

test("a spawn whose check could not run is not changed and its line does not say untracked", async () => {
  let broken = false;
  const app = await lead("hi", { before: () => broken ? down() : undefined });
  broken = true;
  const input = { name: "A", task: 'Finish "Implement gadget"' };
  expect(await spawn(app, "effort-check-down", input)).toBeUndefined();
  const text = textOf(await asyncResult(app, "effort-check-down", input, [{ index: 0, id: "A" }]));
  expect(text).toContain("Kata: A: binding decided when it starts");
  expect(text).not.toContain("untracked");
});

test("a task line in the form of a ticket is not announced as a new item, a plain one is", async () => {
  const app = await lead(undefined);
  const input = { tasks: [{ name: "A", task: "Kata task: Gone App#ab12: fix it" }, { name: "B", task: "Kata task: Write the gadget guide" }] };
  await spawn(app, "effort-forms", input);
  const text = textOf(await asyncResult(app, "effort-forms", input, [{ index: 0, id: "A" }, { index: 1, id: "B" }]));
  expect(text).toContain("Kata: A: binding decided when it starts");
  expect(text).toContain('Kata: B: works a new item ("Write the gadget guide")');
});

test("a background result names each spawn by the id omp gave it, with the requested effort until omp reports the level, then tells the lead once", async () => {
  const app = await lead("hi");
  const input = { tasks: [{ name: "A", task: 'Finish "Implement gadget"' }, { task: "Look around" }] };
  const given = await spawn(app, "effort-result", input);
  const text = textOf(await asyncResult(app, "effort-result", given.input, [{ index: 0, id: "0-A", resolvedModel: "m1" }, { index: 1, id: "1-Explore" }]));
  expect(text).toMatch(/Kata: 0-A: works .*, model m1, effort requested hi, resolved level not reported yet\./);
  expect(text).toContain("Kata: 1-Explore: untracked, model not reported yet, effort auto, resolved level not reported yet.");
  const frame = { parentToolCallId: "effort-result", index: 0, progress: { id: "0-A", resolvedModel: "m2", resolvedThinkingLevel: "low" } };
  await app.emit("task:subagent:progress", frame);
  expect(await view(app)).toContain("Kata: 0-A runs on m2 at effort low.");
  await app.emit("task:subagent:progress", frame);
  expect(await view(app)).not.toContain("runs on");
});

test("a frame that arrives before the result is read is used in the result and not told twice", async () => {
  const app = await lead("hi");
  const input = { name: "Quick", task: 'Finish "Implement gadget"' };
  await spawn(app, "effort-early", input);
  await app.emit("task:subagent:progress", { parentToolCallId: "effort-early", index: 0, progress: { id: "0-Quick", resolvedModel: "m3", resolvedThinkingLevel: "medium" } });
  const text = textOf(await asyncResult(app, "effort-early", { ...input, effort: "hi" }, [{ index: 0, id: "0-Quick" }]));
  expect(text).toMatch(/Kata: 0-Quick: works .*, model m3, effort medium \(requested hi\)\./);
  await app.emit("task:subagent:progress", { parentToolCallId: "effort-early", index: 0, progress: { id: "0-Quick", resolvedModel: "m3", resolvedThinkingLevel: "medium" } });
  expect(await view(app)).not.toContain("runs on");
});

test("a blocking call's results give the resolved model and effort, a failed sibling does not hide the one that ran, and no later notice follows", async () => {
  const app = await lead("hi");
  const input = { tasks: [{ name: "A", task: 'Finish "Implement gadget"' }, { name: "B", task: 'Finish "Write gadget docs"' }] };
  await spawn(app, "effort-sync", input);
  const result = await app.event("tool_result", { toolName: "task", toolCallId: "effort-sync", isError: true, input, content: [{ type: "text", text: "1 failed" }],
    details: { results: [{ index: 0, id: "0-A", resolvedModel: "m4", resolvedThinkingLevel: "high" }] } });
  const text = textOf(result);
  expect(text).toMatch(/Kata: 0-A: works .*, model m4, effort high \(requested hi\)\./);
  expect(text).not.toContain("Kata: B");
  await app.emit("task:subagent:progress", { parentToolCallId: "effort-sync", index: 0, progress: { id: "0-A", resolvedModel: "m4", resolvedThinkingLevel: "high" } });
  expect(await view(app)).not.toContain("runs on");
});

test("a frame of a call from an earlier session is not told after the session changed", async () => {
  const app = await lead("hi");
  const input = { name: "Old", task: 'Finish "Implement gadget"' };
  await spawn(app, "effort-old", input);
  await asyncResult(app, "effort-old", input, [{ index: 0, id: "0-Old" }]);
  await app.switchSession(`effort-${Date.now()}`);
  await app.event("session_start");
  await app.init(["Fresh plan item"]);
  await spawn(app, "effort-new", { name: "New", task: 'Finish "Fresh plan item"' });
  await app.emit("task:subagent:progress", { parentToolCallId: "effort-old", index: 0, progress: { id: "0-Old", resolvedModel: "m5", resolvedThinkingLevel: "low" } });
  expect(await view(app)).not.toContain("runs on");
});

test("a frame of an earlier session is ignored after a switch, though nothing was spawned in the new one", async () => {
  const app = await lead("hi");
  const input = { name: "Old", task: 'Finish "Implement gadget"' };
  await spawn(app, "effort-switched", input);
  await asyncResult(app, "effort-switched", input, [{ index: 0, id: "0-Old" }]);
  await app.switchSession(`effort-switch-${Date.now()}`);
  await app.event("session_start");
  await app.emit("task:subagent:progress", { parentToolCallId: "effort-switched", index: 0, progress: { id: "0-Old", resolvedModel: "m6", resolvedThinkingLevel: "low" } });
  expect(await view(app)).not.toContain("runs on");
});
