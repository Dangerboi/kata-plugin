import { expect, test } from "bun:test";
import { memoryDelegateStore, realKata, unique } from "../support/kata-fixture";
import { createKataCore } from "../../core/kata-core";
import { nodePlatform } from "../../core/node-host";
import type { NativePhase } from "../../core/native-mirror";
import { NATIVE_WORDING } from "../../core/wording";
import { testSettings } from "../support/core-settings";

const PROJECT = "delegates-test";
// The one refusal entry for a change of a host's own list, as every whole-list host asks it: through the core, against a real Kata.
const { binary, cwd, run, kata, text } = realKata({ prefix: "listref", author: "v2-builder", project: PROJECT, adopt: true });

function session() {
  const id = `listref-${unique()}`, entries: any[] = [];
  const core = createKataCore({ platform: nodePlatform, appendEntry: (customType, data) => entries.push({ type: "custom", customType, data }),
    exec: async (_file, args, opts) => run(args, opts.cwd, opts.timeout, undefined, opts.input), delegateStore: memoryDelegateStore() },
    { settings: testSettings(binary), mirror: true, autoStart: false, widget: false, parkedSweep: false, blockedStatus: false, recordRuns: false, entersEarly: true, wording: NATIVE_WORDING });
  const sessionManager = { getSessionId: () => id, getBranch: () => entries };
  return { core, ctx: { cwd, sessionManager }, sub: { cwd, agent: { kind: "sub", id: "child" }, sessionManager } };
}
const list = (statuses: Record<string, NativePhase["tasks"][number]["status"]>): NativePhase[] => [{ name: "Tasks", tasks: Object.entries(statuses).map(([content, status]) => ({ content, status })) }];
const title = (name: string) => `${name} ${unique()}`;

test("a title listed twice is refused, whatever Kata holds", async () => {
  const { core, ctx } = session();
  const a = title("Parse");
  expect(await core.todo.listRefusal(ctx, list({ [a]: "pending" }), [{ name: "Tasks", tasks: [{ content: a, status: "pending" }, { content: a, status: "in_progress" }] }])).toContain(`"${a}" is listed more than once`);
});

test("a new item sent completed is refused: it has no issue to close first", async () => {
  const { core, ctx } = session();
  const [a, b] = [title("Parse"), title("Docs")];
  const previous = list({ [a]: "pending" });
  await core.todo.mirror(ctx, previous);
  const refusal = await core.todo.listRefusal(ctx, previous, list({ [a]: "pending", [b]: "completed" }));
  expect(refusal).toContain(`"${b}" is not in`);
  expect(refusal).toContain("add it as pending first");
});

test("a list that leaves out a task still open in Kata is refused, a removal the host's tool names is not", async () => {
  const { core, ctx } = session();
  const [a, b] = [title("Parse"), title("Docs")];
  const previous = list({ [a]: "pending", [b]: "pending" });
  await core.todo.mirror(ctx, previous);
  expect(await core.todo.listRefusal(ctx, previous, list({ [a]: "pending" }))).toContain(`The new list leaves out tasks that are still open in Kata:\n- "${b}"`);
  expect(await core.todo.listRefusal(ctx, previous, list({ [a]: "pending" }), { op: "rm" })).toBeUndefined();
});

test("a task finished while its issue is open is refused with the close command, and let through once it is closed", async () => {
  const { core, ctx } = session();
  const a = title("Parse");
  const previous = list({ [a]: "in_progress" });
  await core.todo.mirror(ctx, previous);
  const done = list({ [a]: "completed" });
  expect(await core.todo.listRefusal(ctx, previous, done)).toContain("kata close");
  const task = (await kata(["list", "--all", "--status", "all", "--json"])).issues.find((issue: any) => issue.title === a);
  await text(["close", `${PROJECT}#${task.short_id}`, "--wontfix", "--message", "Closed by the test to show a close lifts the refusal of done."]);
  expect(await core.todo.listRefusal(ctx, previous, done)).toBeUndefined();
});

test("the last item of an open ticket may be ticked by the lead, whichever host's list says so: the ticket stays open", async () => {
  const { core, ctx } = session();
  const ticket = `${PROJECT}#${(await kata(["create", `Ticket ${unique()}`, "--force-new", "--json"])).issue.short_id}`;
  const item = `${ticket}: work it`, other = title("Plain");
  const previous = list({ [item]: "in_progress", [other]: "pending" });
  await core.todo.mirror(ctx, previous);
  expect(await core.todo.listRefusal(ctx, previous, list({ [item]: "completed", [other]: "pending" }))).toBeUndefined();
});

test("a context with an agent is a delegate's by default: with no assignment its list is let through", async () => {
  const { core, ctx, sub } = session();
  const a = title("Parse");
  const previous = list({ [a]: "pending" });
  await core.todo.mirror(ctx, previous);
  const done = list({ [a]: "completed" });
  expect(await core.todo.listRefusal(ctx, previous, done)).toContain("kata close");
  expect(await core.todo.listRefusal(sub, previous, done)).toBeUndefined();
});
