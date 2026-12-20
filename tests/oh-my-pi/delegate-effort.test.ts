import { expect, test } from "bun:test";
import { v2Fixture } from "./v2-fixture";
import { setPluginSettings } from "./omp-host";

const { host } = v2Fixture();
const TASK_WITH_EFFORT = [{ name: "task", parameters: { type: "object", properties: { task: {}, effort: { enum: ["lo", "med", "hi"] } } } }];
const TASK_WITHOUT_EFFORT = [{ name: "task", parameters: { type: "object", properties: { task: {} } } }];
const textOf = (result: any) => (result?.content ?? []).map((part: any) => part.text).join("\n");

async function lead(effort: string | undefined, tools: { name: string; parameters?: unknown }[], items = ["Implement gadget", "Write gadget docs"]) {
  setPluginSettings(() => effort ? { delegateEffort: effort } : {});
  const app = host({ tools }); await app.event("session_start"); await app.init(items);
  return app;
}

test("delegateEffort gives each bound spawn of a batch an effort, keeps one the call set, and leaves an untracked spawn alone", async () => {
  const app = await lead("hi", TASK_WITH_EFFORT);
  const result: any = await app.event("tool_call", { toolName: "task", toolCallId: "effort-batch", input: { context: "c", tasks: [
    { name: "A", task: 'Finish "Implement gadget"' }, { name: "B", task: 'Finish "Write gadget docs"', effort: "lo" }, { name: "C", task: "Look around the repo" },
  ] } });
  expect(result.input.tasks.map((t: any) => t.effort)).toEqual(["hi", "lo", undefined]);
  expect(result.input.context).toBe("c");
});

test("a single bound spawn gets the effort on the call itself", async () => {
  const app = await lead("med", TASK_WITH_EFFORT);
  const result: any = await app.event("tool_call", { toolName: "task", toolCallId: "effort-single", input: { name: "A", task: 'Finish "Implement gadget"' } });
  expect(result.input).toMatchObject({ name: "A", effort: "med" });
});

test("a Kata task line counts as bound", async () => {
  const app = await lead("lo", TASK_WITH_EFFORT);
  const result: any = await app.event("tool_call", { toolName: "task", toolCallId: "effort-marker", input: { name: "A", task: "Do it\nKata task: Brand new work" } });
  expect(result.input.effort).toBe("lo");
});

test("nothing changes with the setting off", async () => {
  const app = await lead(undefined, TASK_WITH_EFFORT);
  expect(await app.event("tool_call", { toolName: "task", toolCallId: "effort-off", input: { name: "A", task: 'Finish "Implement gadget"' } })).toBeUndefined();
});

test("without an effort field in omp's task tool the input stays and the lead is told once", async () => {
  const app = await lead("hi", TASK_WITHOUT_EFFORT);
  expect(await app.event("tool_call", { toolName: "task", toolCallId: "effort-gone-1", input: { name: "A", task: 'Finish "Implement gadget"' } })).toBeUndefined();
  expect(await app.event("tool_call", { toolName: "task", toolCallId: "effort-gone-2", input: { name: "B", task: 'Finish "Write gadget docs"' } })).toBeUndefined();
  const told = JSON.stringify(await app.event("tool_result", { toolName: "todo", isError: false, content: [], details: { op: "view", phases: [] } }));
  expect(told.split("task.enableEffort").length - 1).toBe(1);
});

test("a task result names each spawn's item, model and effort, then tells the lead what auto resolved to", async () => {
  const app = await lead("hi", TASK_WITH_EFFORT);
  const input = { tasks: [{ name: "A", task: 'Finish "Implement gadget"' }, { name: "B", task: "Look around" }] };
  const given: any = await app.event("tool_call", { toolName: "task", toolCallId: "effort-result", input });
  const result = await app.event("tool_result", { toolName: "task", toolCallId: "effort-result", isError: false, input: given.input, content: [{ type: "text", text: "started" }],
    details: { async: { jobIds: ["A", "B"] }, progress: [{ index: 0, id: "A", resolvedModel: "m1" }, { index: 1, id: "B" }] } });
  const text = textOf(result);
  expect(text).toContain("Kata: A: works ");
  expect(text).toMatch(/Kata: A: works .*model m1, effort hi\./);
  expect(text).toContain("Kata: B: untracked, model pending, effort auto.");
  await app.emit("task:subagent:progress", { parentToolCallId: "effort-result", index: 1, progress: { id: "B", resolvedModel: "m2", resolvedThinkingLevel: "low" } });
  const view = JSON.stringify(await app.event("tool_result", { toolName: "todo", isError: false, content: [], details: { op: "view", phases: [] } }));
  expect(view).toContain("Kata: B runs on m2 at effort low.");
});
