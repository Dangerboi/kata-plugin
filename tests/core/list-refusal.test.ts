import { expect, test } from "bun:test";
import { realKata, unique } from "../support/kata-fixture";
import type { NativePhase } from "../../core/native-mirror";
import { ompCore } from "../support/core-host";
import { daemonUnavailable } from "../support/kata-errors";

const PROJECT = "delegates-test";
// The one refusal entry for a change of a host's own list, as every whole-list host asks it: through the core, against a real Kata.
const { binary, cwd, run, kata, text } = realKata({ prefix: "listref", author: "v2-builder", project: PROJECT, adopt: true });

type Fault = (args: string[]) => { code: number; stdout: string; stderr: string } | undefined;

function session(fault: Fault = () => undefined) {
  const id = `listref-${unique()}`, entries: any[] = [];
  const core = ompCore({ entries, executable: binary, exec: async (_file, args, opts) => fault(args) ?? run(args, opts.cwd, opts.timeout, undefined, opts.input) });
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

// Steps whose create did not succeed. `down` chooses how Kata fails the create of the named step, until `lift`.
function failingCreate(step: string, outage = false) {
  let failing = true;
  const s = session(args => failing && args[0] === "create" && args.some(arg => arg === step) ? outage ? daemonUnavailable() : { code: 1, stdout: "", stderr: "create refused by the test" } : undefined);
  return { ...s, lift: () => { failing = false; } };
}
const issueTitled = async (name: string) => (await kata(["list", "--all", "--status", "all", "--json"])).issues.find((issue: any) => issue.title === name);

test("a refused step is told on the todo result and created when the same list is sent again", async () => {
  const [a, b] = [title("Parse"), title("Docs")];
  const { core, ctx, lift } = failingCreate(b);
  await core.todo.mirror(ctx, list({ [a]: "pending" }));
  const both = list({ [a]: "pending", [b]: "pending" });
  expect((await core.todo.result(ctx, both, { applies: true })).notice).toContain("create refused by the test");
  expect(await issueTitled(b)).toBeUndefined();
  lift();
  await core.todo.mirror(ctx, both);
  expect((await issueTitled(b))?.status).toBe("open");
});

test("a step Kata refused to create cannot be marked completed", async () => {
  const [a, b] = [title("Parse"), title("Docs")];
  const { core, ctx } = failingCreate(b);
  await core.todo.mirror(ctx, list({ [a]: "pending" }));
  const previous = list({ [a]: "pending", [b]: "pending" });
  await core.todo.mirror(ctx, previous);
  const done = list({ [a]: "pending", [b]: "completed" });
  expect(await core.todo.listRefusal(ctx, previous, done)).toContain(`"${b}" has no Kata issue yet`);
  expect(await core.todo.listRefusal(ctx, previous, done, { op: "done" })).toContain(`"${b}" has no Kata issue yet`);
});

test("a step made during an outage and finished before recovery is created then and stays open", async () => {
  const [a, b] = [title("Parse"), title("Docs")];
  const { core, ctx, lift } = failingCreate(b, true);
  await core.todo.mirror(ctx, list({ [a]: "pending" }));
  await core.todo.mirror(ctx, list({ [a]: "pending", [b]: "pending" }));
  const done = list({ [a]: "pending", [b]: "completed" });
  await core.todo.mirror(ctx, done);
  expect(await issueTitled(b)).toBeUndefined();
  lift();
  await core.todo.mirror(ctx, done);
  expect((await issueTitled(b))?.status).toBe("open");
});

test("a repeated step that Kata refused to create cannot be completed on its finished twin", async () => {
  const [a, b] = [title("Run tests"), title("Docs")];
  let failing = false;
  const s = session(args => failing && args[0] === "create" && args.includes(a) ? { code: 1, stdout: "", stderr: "create refused by the test" } : undefined);
  await s.core.todo.mirror(s.ctx, list({ [a]: "pending", [b]: "pending" }));
  const task = (await kata(["list", "--all", "--status", "all", "--json"])).issues.find((issue: any) => issue.title === a);
  await text(["close", `${PROJECT}#${task.short_id}`, "--wontfix", "--message", "Closed by the test so that the plan has nothing open when the next issue is claimed."]);
  await s.core.todo.mirror(s.ctx, list({ [a]: "completed", [b]: "completed" }));
  failing = true;
  const repeated = list({ [a]: "pending" });
  await s.core.todo.mirror(s.ctx, repeated);
  expect(await s.core.todo.listRefusal(s.ctx, repeated, list({ [a]: "completed" }))).toContain(`"${a}" has no Kata issue yet`);
});

test("steps a refused read left without an issue cannot be completed, and the refusal blames the setup", async () => {
  const [a, b] = [title("Parse"), title("Docs")];
  let failing = false;
  const s = session(args => failing && args[0] === "show" ? { code: 1, stdout: "", stderr: "show refused by the test" } : undefined);
  await s.core.todo.mirror(s.ctx, list({ [a]: "pending" }));
  failing = true;
  const previous = list({ [a]: "pending", [b]: "pending" });
  await s.core.todo.mirror(s.ctx, previous);
  expect(await s.core.todo.listRefusal(s.ctx, previous, list({ [a]: "pending", [b]: "completed" }))).toContain("could not be set up");
});
