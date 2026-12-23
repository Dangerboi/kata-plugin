import { expect, test } from "bun:test";
import { realKata, unique } from "../support/kata-fixture";
import type { NativePhase } from "../../core/native-mirror";
import { ompCore } from "../support/core-host";
import { daemonUnavailable } from "../support/kata-errors";

const PROJECT = "delegates-test";
// The one refusal entry for a change of a host's own list, as every whole-list host asks it: through the core, against a real Kata.
const { binary, cwd, run, kata, text } = realKata({ prefix: "listref", author: "v2-builder", project: PROJECT, adopt: true });

type Fault = (args: string[]) => { code: number; stdout: string; stderr: string } | undefined;

function session(fault: Fault = () => undefined, { wholeList, id = `listref-${unique()}`, entries = [] }: { wholeList?: true; id?: string; entries?: any[] } = {}) {
  const core = ompCore({ entries, wholeList, executable: binary, exec: async (_file, args, opts) => fault(args) ?? run(args, opts.cwd, opts.timeout, undefined, opts.input) });
  const sessionManager = { getSessionId: () => id, getBranch: () => entries };
  return { core, id, entries, ctx: { cwd, sessionManager }, sub: { cwd, agent: { kind: "sub", id: "child" }, sessionManager } };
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
  // Both closed in Kata: an `init` that leaves out a task still open is refused.
  for (const issue of (await kata(["list", "--all", "--status", "all", "--json"])).issues.filter((issue: any) => issue.title === a || issue.title === b)) {
    await text(["close", `${PROJECT}#${issue.short_id}`, "--done", "--message", "Closed by the test so that the plan has nothing open when the step is repeated.", "--evidence", "external:checked"]);
  }
  await s.core.todo.mirror(s.ctx, list({ [a]: "completed", [b]: "completed" }));
  failing = true;
  const repeated = list({ [a]: "pending" });
  // omp says a plan is new by its `init` alone: without it the list only reopens the finished step.
  expect(await s.core.todo.listRefusal(s.ctx, list({ [a]: "completed", [b]: "completed" }), repeated, { op: "init" })).toBeUndefined();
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

// A plan whose own step is finished and beside it somebody else's open "Run tests", moved to a claimed issue.
async function movedPastSomebodyElses(wholeList?: true, status: "pending" | "in_progress" = "pending", fault?: Fault) {
  const s = session(fault, { wholeList });
  const mine = title("Mine"), shared = title("Run tests");
  await s.core.todo.mirror(s.ctx, list({ [mine]: "pending" }));
  const issues = async () => (await kata(["list", "--all", "--status", "all", "--json"])).issues;
  const task = (await issues()).find((issue: any) => issue.title === mine);
  const parent = task.parent.qualified_id;
  await kata(["create", shared, "--parent", parent, "--owner", "bob", "--meta", "todo.phase=Tasks", "--force-new", "--json"]);
  await s.core.todo.mirror(s.ctx, list({ [mine]: "pending", [shared]: status }));
  await text(["close", `${PROJECT}#${task.short_id}`, "--wontfix", "--message", "Closed by the test so that the plan has nothing open when the next issue is claimed."]);
  await s.core.todo.mirror(s.ctx, list({ [mine]: "completed", [shared]: status }));
  const next = `${PROJECT}#${(await kata(["create", title("Next ticket"), "--force-new", "--json"])).issue.short_id}`;
  await kata(["claim", next, "--json"]);
  await s.core.tools.result(s.ctx, { shell: { command: `kata claim ${next}` }, content: "", details: { exitCode: 0 } });
  expect(await s.core.tools.keptClaim(s.ctx)).toContain(`go under ${next}`);
  const titled = async (name: string) => (await issues()).filter((issue: any) => issue.title === name).length;
  return { ...s, mine, shared, titled };
}

test("after a move, a new plan that names a title left open at the old parent makes this session's own issue", async () => {
  const { core, ctx, mine, shared, titled } = await movedPastSomebodyElses();
  await core.todo.mirror(ctx, list({ [mine]: "completed", [shared]: "pending" }));
  expect(await titled(shared)).toBe(1);
  const plan = list({ [shared]: "pending" });
  expect(await core.todo.listRefusal(ctx, list({ [mine]: "completed", [shared]: "pending" }), plan, { op: "init" })).toBeUndefined();
  await core.todo.mirror(ctx, plan);
  expect(await titled(shared)).toBe(2);
});

// A finished step somebody else owns, in a plan with another step open.
async function ownedFinishedStep(fault: (args: string[]) => ReturnType<Fault>) {
  const s = session(fault);
  const a = title("Theirs"), b = title("Open");
  await s.core.todo.mirror(s.ctx, list({ [a]: "pending", [b]: "pending" }));
  const task = (await kata(["list", "--all", "--status", "all", "--json"])).issues.find((issue: any) => issue.title === a);
  await kata(["assign", `${PROJECT}#${task.short_id}`, "other-actor", "--json"]);
  await text(["close", `${PROJECT}#${task.short_id}`, "--done", "--message", "Closed by the test, as the other actor's finished step that the list then reopens.", "--evidence", "external:checked"]);
  await s.core.todo.mirror(s.ctx, list({ [a]: "completed", [b]: "pending" }));
  const count = async () => (await kata(["list", "--all", "--status", "all", "--json"])).issues.filter((issue: any) => issue.title === a).length;
  return { ...s, a, b, count };
}

test("a refused reopen is no step without an issue: it can be put back to completed", async () => {
  const { core, ctx, a, b, count } = await ownedFinishedStep(() => undefined);
  const reopened = list({ [a]: "pending", [b]: "pending" }), done = list({ [a]: "completed", [b]: "pending" });
  expect((await core.todo.result(ctx, reopened, { applies: true })).notice).toContain("other-actor");
  expect(await core.todo.listRefusal(ctx, reopened, done)).toBeUndefined();
  await core.todo.mirror(ctx, done);
  expect(await count()).toBe(1);
});

test("a reopen an outage interrupted makes no second issue when the step is completed again", async () => {
  let down = false;
  const { core, ctx, a, b, count } = await ownedFinishedStep(() => down ? daemonUnavailable() : undefined);
  down = true;
  await core.todo.mirror(ctx, list({ [a]: "pending", [b]: "pending" }));
  await core.todo.mirror(ctx, list({ [a]: "completed", [b]: "pending" }));
  down = false;
  await core.todo.mirror(ctx, list({ [a]: "completed", [b]: "pending" }));
  expect(await count()).toBe(1);
});

test("after a move, a title left open at the old parent cannot be completed without an issue of its own", async () => {
  const { core, ctx, mine, shared } = await movedPastSomebodyElses();
  const previous = list({ [mine]: "completed", [shared]: "pending" });
  await core.todo.mirror(ctx, previous);
  expect(await core.todo.listRefusal(ctx, previous, list({ [mine]: "completed", [shared]: "completed" }))).toContain(`"${shared}" has no Kata issue here`);
});

test("on a whole-list host a title left open at the old parent stays theirs while repeated as pending, and started is this session's own", async () => {
  const { core, ctx, mine, shared, titled } = await movedPastSomebodyElses(true);
  const added = title("New step");
  await core.todo.mirror(ctx, list({ [mine]: "completed", [shared]: "pending" }));
  await core.todo.mirror(ctx, list({ [mine]: "completed", [shared]: "pending", [added]: "pending" }));
  expect(await titled(added)).toBe(1);
  expect(await titled(shared)).toBe(1);
  await core.todo.mirror(ctx, list({ [mine]: "completed", [shared]: "in_progress", [added]: "pending" }));
  expect(await titled(shared)).toBe(2);
});

test("a step a cut-off pass made is not made again when it is closed before the pass is replayed", async () => {
  const first = session(undefined, { wholeList: true });
  const [x, a, b] = [title("Earlier"), title("Cut first"), title("Cut second")];
  const issues = async () => (await kata(["list", "--all", "--status", "all", "--json"])).issues;
  const close = async (name: string) => {
    const issue = (await issues()).find((found: any) => found.title === name);
    await text(["close", `${PROJECT}#${issue.short_id}`, "--done", "--message", "Closed by the test as the agent closes a step it has finished and checked.", "--evidence", "external:checked"]);
  };
  await first.core.todo.mirror(first.ctx, list({ [x]: "pending" }));
  await close(x);
  await first.core.todo.mirror(first.ctx, list({ [x]: "completed" }));
  // The pass for the next list makes its steps and is cut off before the host saves what it mirrored.
  const saved = first.entries.length, previous = list({ [a]: "in_progress", [b]: "pending" });
  first.core.todo.recovery.begin(previous);
  await first.core.todo.mirror(first.ctx, previous);
  const record = first.core.todo.recovery.saved();
  first.entries.length = saved;
  const next = session(undefined, { wholeList: true, id: first.id, entries: first.entries });
  next.core.todo.recovery.load(record);
  await close(a);
  await next.core.todo.mirror(next.ctx, previous);
  expect((await issues()).filter((found: any) => found.title === a)).toHaveLength(1);
});

test("a dropped step put back during an outage and completed before Kata returns is restored and flagged", async () => {
  let down = false;
  const s = session(() => down ? daemonUnavailable() : undefined);
  const [a, b] = [title("Dropped"), title("Open")];
  await s.core.todo.mirror(s.ctx, list({ [a]: "pending", [b]: "pending" }));
  const find = async () => (await kata(["list", "--all", "--status", "all", "--json"])).issues.filter((issue: any) => issue.title === a);
  await text(["close", `${PROJECT}#${(await find())[0].short_id}`, "--wontfix", "--message", "Closed by the test so that the step is a dropped one the list then puts back."]);
  await s.core.todo.mirror(s.ctx, list({ [a]: "completed", [b]: "pending" }));
  down = true;
  await s.core.todo.mirror(s.ctx, list({ [a]: "pending", [b]: "pending" }));
  const done = list({ [a]: "completed", [b]: "pending" });
  await s.core.todo.mirror(s.ctx, done);
  down = false;
  await s.core.todo.mirror(s.ctx, done);
  const open = (await find()).filter((issue: any) => issue.status === "open");
  expect(open).toHaveLength(1);
  const shown = await kata(["show", `${PROJECT}#${open[0].short_id}`, "--json"]);
  expect(shown.labels.map((label: any) => label.label ?? label)).toContain("needs-review");
});

test("a whole list repeating as in progress a title left open at the old parent makes no issue of its own", async () => {
  const { core, ctx, mine, shared, titled } = await movedPastSomebodyElses(true, "in_progress");
  await core.todo.mirror(ctx, list({ [mine]: "completed", [shared]: "in_progress" }));
  expect(await titled(shared)).toBe(1);
});

test("a step finished before the move, opened again during an outage and completed, gets its issue once Kata is back", async () => {
  let down = false;
  const { core, ctx, mine, shared, titled } = await movedPastSomebodyElses(undefined, "pending", () => down ? daemonUnavailable() : undefined);
  down = true;
  await core.todo.mirror(ctx, list({ [mine]: "pending", [shared]: "pending" }));
  const done = list({ [mine]: "completed", [shared]: "pending" });
  await core.todo.mirror(ctx, done);
  down = false;
  await core.todo.mirror(ctx, done);
  expect(await titled(mine)).toBe(2);
});

test("a new plan's repeat whose create failed in a pass that ended gets a new issue, not the finished one back", async () => {
  let down = false;
  const step = title("Repeated");
  const s = session(args => down && args[0] === "create" && args.includes(step) ? daemonUnavailable() : undefined, { wholeList: true });
  const issues = async () => (await kata(["list", "--all", "--status", "all", "--json"])).issues.filter((issue: any) => issue.title === step);
  await s.core.todo.mirror(s.ctx, list({ [step]: "pending" }));
  await text(["close", `${PROJECT}#${(await issues())[0].short_id}`, "--done", "--message", "Closed by the test as the agent closes a step it has finished and checked.", "--evidence", "external:checked"]);
  await s.core.todo.mirror(s.ctx, list({ [step]: "completed" }));
  const repeated = list({ [step]: "pending" });
  s.core.todo.recovery.begin(repeated);
  down = true;
  await s.core.todo.mirror(s.ctx, repeated);
  down = false;
  await s.core.todo.mirror(s.ctx, repeated);
  expect((await issues()).map((issue: any) => issue.status).sort()).toEqual(["closed", "open"]);
});

test("a dropped step Kata refused to restore cannot be completed, and is called closed, not missing", async () => {
  let failing = false;
  const step = title("Dropped");
  const s = session(args => failing && args[0] === "create" && args.includes(step) ? { code: 1, stdout: "", stderr: "create refused by the test" } : undefined);
  const other = title("Open");
  await s.core.todo.mirror(s.ctx, list({ [step]: "pending", [other]: "pending" }));
  const task = (await kata(["list", "--all", "--status", "all", "--json"])).issues.find((issue: any) => issue.title === step);
  await text(["close", `${PROJECT}#${task.short_id}`, "--wontfix", "--message", "Closed by the test so that the step is a dropped one the list then puts back."]);
  await s.core.todo.mirror(s.ctx, list({ [step]: "completed", [other]: "pending" }));
  failing = true;
  const back = list({ [step]: "pending", [other]: "pending" });
  await s.core.todo.mirror(s.ctx, back);
  expect(await s.core.todo.listRefusal(s.ctx, back, list({ [step]: "completed", [other]: "pending" }))).toContain("still closed as wontfix");
});
