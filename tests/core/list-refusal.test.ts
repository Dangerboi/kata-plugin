import { expect, test } from "bun:test";
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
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

// What a person did to a listed step's issue in Kata, and what each later list change gets while the list holds the earlier title.
// `titled`: the issues of that title once the unchanged list is mirrored again; `open`: whether the step's issue stays open throughout.
const issuesTitled = async (name: string) => (await kata(["list", "--all", "--status", "all", "--json"])).issues.filter((issue: any) => issue.title === name);
const changes = [
  { state: "renamed", doneSays: (_ref: string, now: string) => `is "${now}" in Kata now`, titled: 0, open: true,
    change: async (ref: string, now: string) => { await kata(["edit", ref, "--title", now, "--json"]); } },
  { state: "moved", doneSays: (ref: string) => `is open in Kata as ${ref}`, titled: 1, open: true,
    change: async (ref: string) => {
      const other = (await kata(["create", `Elsewhere ${unique()}`, "--force-new", "--json"])).issue.short_id;
      await kata(["edit", ref, "--parent", `${PROJECT}#${other}`, "--json"]);
    } },
  { state: "deleted", doneSays: undefined, titled: 0, open: false,
    change: async (ref: string) => { await kata(["delete", ref, "--force", "--confirm", `DELETE ${ref}`, "--json"]); } },
] as const;

for (const { state, change, doneSays, titled, open } of changes) {
  test(`a ${state} step: done is ${doneSays ? "refused" : "let through"}, the same list makes no issue, and dropping it writes nothing`, async () => {
    const { core, ctx } = session();
    const [a, b, now] = [title("Parse"), title("Docs"), title("Renamed")];
    const previous = list({ [a]: "in_progress", [b]: "pending" });
    await core.todo.mirror(ctx, previous);
    const ref = `${PROJECT}#${(await issuesTitled(a))[0].short_id}`;
    await change(ref, now);
    const refusal = await core.todo.listRefusal(ctx, previous, list({ [a]: "completed", [b]: "pending" }));
    if (doneSays) expect(refusal).toContain(doneSays(ref, now));
    else expect(refusal).toBeUndefined();
    await core.todo.mirror(ctx, previous);
    expect(await issuesTitled(a)).toHaveLength(titled);
    if (state === "moved") {
      expect(await core.todo.listRefusal(ctx, previous, list({ [b]: "pending" }))).toBeUndefined();
      await core.todo.mirror(ctx, list({ [b]: "pending" }));
    }
    if (open) expect((await kata(["show", ref, "--json"])).issue.status).toBe("open");
  });
}

test("a deleted step's title gets a new issue when a later list starts it, and the result names kata restore", async () => {
  const { core, ctx } = session();
  const [a, b] = [title("Parse"), title("Docs")];
  await core.todo.mirror(ctx, list({ [a]: "pending", [b]: "pending" }));
  const ref = `${PROJECT}#${(await issuesTitled(a))[0].short_id}`;
  await kata(["delete", ref, "--force", "--confirm", `DELETE ${ref}`, "--json"]);
  const started = list({ [a]: "in_progress", [b]: "pending" });
  expect((await core.todo.result(ctx, started, { applies: true })).notice).toContain("kata restore");
  expect((await issuesTitled(a)).map((issue: any) => issue.status)).toEqual(["open"]);
});

test("an item a subagent works is not cancelled, removed or left out, and renaming it renames its issue", async () => {
  const { core, ctx, id } = session();
  const [a, b, now] = [title("Parse"), title("Docs"), title("Renamed")];
  const previous = list({ [a]: "pending", [b]: "pending" });
  await core.todo.mirror(ctx, previous);
  await core.delegates.start({ id: "alpha", sessionId: "alpha", leadSessionId: id, text: a });
  const kept = "is worked by subagent";
  expect(await core.todo.listRefusal(ctx, previous, list({ [a]: "abandoned", [b]: "pending" }))).toContain(kept);
  expect(await core.todo.listRefusal(ctx, previous, list({ [b]: "pending" }), { op: "rm" })).toContain(kept);
  expect(await core.todo.listRefusal(ctx, previous, list({ [b]: "pending" }))).toContain(kept);
  await core.todo.mirror(ctx, list({ [now]: "pending", [b]: "pending" }), { renames: [{ from: a, to: now }] });
  expect(await issuesTitled(now)).toHaveLength(1);
  expect(await issuesTitled(a)).toHaveLength(0);
});

test("a title Kata already holds is no rename: the list takes it up with no second issue", async () => {
  const { core, ctx } = session();
  const [a, now] = [title("Parse"), title("Renamed")];
  await core.todo.mirror(ctx, list({ [a]: "pending" }));
  const ref = `${PROJECT}#${(await issuesTitled(a))[0].short_id}`;
  await kata(["edit", ref, "--title", now, "--json"]);
  await core.todo.mirror(ctx, list({ [now]: "pending" }), { renames: [{ from: a, to: now }] });
  expect(await issuesTitled(now)).toHaveLength(1);
  expect(await issuesTitled(a)).toHaveLength(0);
});

test("a plan in a project renamed in Kata is found again by its parent's uid", async () => {
  const { core, ctx } = session();
  const a = title("Parse"), renamed = `${PROJECT}-renamed`, toml = path.join(cwd, ".kata.toml"), before = readFileSync(toml, "utf8");
  const previous = list({ [a]: "pending" });
  await core.todo.mirror(ctx, previous);
  await kata(["projects", "rename", PROJECT, renamed, "--json"]);
  try {
    writeFileSync(toml, before.replace(PROJECT, renamed));
    expect(await core.todo.listRefusal(ctx, previous, list({ [a]: "completed" }))).toContain(`${renamed}#`);
  } finally {
    await kata(["projects", "rename", renamed, PROJECT, "--json"]);
    writeFileSync(toml, before);
  }
});

// Steps whose issues a person renamed or moved in Kata while the list kept the earlier titles.
const refOfTitle = async (name: string) => `${PROJECT}#${(await issuesTitled(name))[0].short_id}`;
const shownOf = async (ref: string) => (await kata(["show", ref, "--json"])).issue;
const retitle = (ref: string, now: string) => kata(["edit", ref, "--title", now, "--json"]);
const elsewhere = async (ref: string) => {
  const other = (await kata(["create", `Elsewhere ${unique()}`, "--force-new", "--json"])).issue.short_id;
  await kata(["edit", ref, "--parent", `${PROJECT}#${other}`, "--json"]);
};
const finish = (ref: string) => text(["close", ref, "--done", "--message", "Closed by the test as the agent closes a step it has finished and checked.", "--evidence", "external:checked"]);
async function pair(options: { wholeList?: true; fault?: Fault } = {}) {
  const s = session(options.fault, { wholeList: options.wholeList });
  const [a, b] = [title("Parse"), title("Docs")];
  await s.core.todo.mirror(s.ctx, list({ [a]: "pending", [b]: "pending" }));
  return { ...s, a, b, refA: await refOfTitle(a), refB: await refOfTitle(b) };
}

test("a new plan's repeat of a finished step that was renamed gets its own issue", async () => {
  const s = session(undefined, { wholeList: true });
  const a = title("Parse");
  await s.core.todo.mirror(s.ctx, list({ [a]: "pending" }));
  const first = await refOfTitle(a);
  await finish(first);
  await s.core.todo.mirror(s.ctx, list({ [a]: "completed" }));
  await retitle(first, title("Parse v1"));
  await s.core.todo.mirror(s.ctx, list({ [a]: "pending" }));
  expect((await shownOf(first)).status).toBe("closed");
  expect((await issuesTitled(a)).map((issue: any) => issue.status)).toEqual(["open"]);
});

test("a step renamed to another step's title is told apart from it", async () => {
  const { core, ctx, a, b, refA, refB } = await pair();
  await retitle(refA, b);
  expect(await core.todo.listRefusal(ctx, list({ [a]: "pending", [b]: "pending" }), list({ [a]: "completed", [b]: "pending" }))).toContain(`kata close ${refA}`);
  expect(await core.todo.listRefusal(ctx, list({ [a]: "pending", [b]: "pending" }), list({ [a]: "completed", [b]: "pending" }))).toContain(`keep listing it as "${a}"`);
  await core.todo.mirror(ctx, list({ [a]: "pending", [b]: "abandoned" }));
  expect([(await shownOf(refA)).status, (await shownOf(refB)).status]).toEqual(["open", "closed"]);
});

test("a step keeps its issue when another issue is renamed to its title, and cancelling it closes that one", async () => {
  const { core, ctx, a, b, refA, refB } = await pair();
  await retitle(refA, title("Lex"));
  await retitle(refB, a);
  await core.todo.mirror(ctx, list({ [a]: "abandoned", [b]: "pending" }));
  expect([(await shownOf(refA)).status, (await shownOf(refB)).status]).toEqual(["closed", "open"]);
});

test("a renamed step left out of a list is refused under the title the list holds, and listed under both is one issue", async () => {
  const { core, ctx, a, b, refA } = await pair();
  const now = title("Renamed");
  await retitle(refA, now);
  const previous = list({ [a]: "pending", [b]: "pending" });
  expect(await core.todo.listRefusal(ctx, previous, list({ [b]: "pending" }))).toContain(`is "${now}" in Kata now`);
  expect(await core.todo.listRefusal(ctx, previous, list({ [now]: "pending", [a]: "pending", [b]: "pending" }))).toContain("are one issue in Kata");
});

test("a renamed step ticked under its new title after its close is not called new", async () => {
  const { core, ctx, a, b, refA } = await pair();
  const now = title("Renamed");
  await retitle(refA, now);
  await finish(refA);
  expect(await core.todo.listRefusal(ctx, list({ [a]: "pending", [b]: "pending" }), list({ [now]: "completed", [b]: "pending" }))).toBeUndefined();
});

test("an annotated tick of a step that was still pending names the title to send", async () => {
  const { core, ctx, a, b, refA } = await pair();
  await finish(refA);
  expect(await core.todo.listRefusal(ctx, list({ [a]: "pending", [b]: "pending" }), list({ [`${a} (7 entries)`]: "completed", [b]: "pending" }))).toContain(`"${a}"`);
});

test("rewording a step whose issue was moved makes no second issue", async () => {
  const { core, ctx, a, b, refA } = await pair();
  await elsewhere(refA);
  const now = title("Reworded");
  await core.todo.mirror(ctx, list({ [now]: "pending", [b]: "pending" }), { renames: [{ from: a, to: now }] });
  expect(await issuesTitled(now)).toHaveLength(0);
});

test("a moved step whose issue cannot be read is not made again", async () => {
  let unreadable = "";
  const { core, ctx, a, b, refA } = await pair({ fault: args => args[0] === "show" && args.includes(unreadable) ? { code: 1, stdout: "", stderr: "show refused by the test" } : undefined });
  await elsewhere(refA);
  unreadable = refA;
  await core.todo.mirror(ctx, list({ [a]: "in_progress", [b]: "pending" }));
  expect(await issuesTitled(a)).toHaveLength(1);
});

test("a start sent while the issue was moved away is written once it is back", async () => {
  const { core, ctx, a, b, refA, refB } = await pair();
  const parent = (await kata(["show", refB, "--json"])).parent.qualified_id;
  await elsewhere(refA);
  const started = list({ [a]: "in_progress", [b]: "pending" });
  await core.todo.mirror(ctx, started);
  await kata(["edit", refA, "--parent", parent, "--json"]);
  await core.todo.mirror(ctx, started);
  expect((await shownOf(refA)).metadata["todo.status"]).toBe("in_progress");
});

test("a renamed step reopens the newest of its finished runs", async () => {
  const s = session(undefined, { wholeList: true });
  const [a, b] = [title("Parse"), title("Docs")];
  await s.core.todo.mirror(s.ctx, list({ [a]: "pending" }));
  const first = await refOfTitle(a);
  await finish(first);
  await s.core.todo.mirror(s.ctx, list({ [a]: "completed" }));
  await s.core.todo.mirror(s.ctx, list({ [a]: "pending", [b]: "pending" }));
  const second = `${PROJECT}#${(await issuesTitled(a)).find((issue: any) => issue.status === "open").short_id}`;
  await finish(second);
  await s.core.todo.mirror(s.ctx, list({ [a]: "completed", [b]: "pending" }));
  await retitle(second, title("Renamed"));
  await s.core.todo.mirror(s.ctx, list({ [a]: "pending", [b]: "pending" }));
  expect([(await shownOf(first)).status, (await shownOf(second)).status]).toEqual(["closed", "open"]);
});

test("a step a cut-off pass made keeps its issue when it is renamed before the replay", async () => {
  const first = session(undefined, { wholeList: true });
  const [x, a] = [title("Earlier"), title("Cut")];
  await first.core.todo.mirror(first.ctx, list({ [x]: "pending" }));
  const saved = first.entries.length, previous = list({ [x]: "pending", [a]: "in_progress" });
  first.core.todo.recovery.begin(previous);
  await first.core.todo.mirror(first.ctx, previous);
  const record = first.core.todo.recovery.saved();
  first.entries.length = saved;
  const next = session(undefined, { wholeList: true, id: first.id, entries: first.entries });
  next.core.todo.recovery.load(record);
  await retitle(await refOfTitle(a), title("Renamed"));
  await next.core.todo.mirror(next.ctx, list({ [x]: "pending", [a]: "pending" }));
  expect(await issuesTitled(a)).toHaveLength(0);
});

test("a step deleted, restored and deleted again is told each time", async () => {
  const { core, ctx, a, b, refA } = await pair();
  const same = list({ [a]: "pending", [b]: "pending" });
  const remove = () => kata(["delete", refA, "--force", "--confirm", `DELETE ${refA}`, "--json"]);
  await remove();
  expect((await core.todo.result(ctx, same, { applies: true })).notice).toContain("was deleted");
  await kata(["restore", refA, "--json"]);
  await core.todo.mirror(ctx, same);
  await core.todo.result(ctx, same, { applies: true });
  await remove();
  await core.todo.mirror(ctx, same);
  expect((await core.todo.result(ctx, same, { applies: true })).notice).toContain("was deleted");
});

test("a deleted ticket takes its item out of the plan, and a replacing init does not make it a plain task", async () => {
  const s = session();
  const ticket = `${PROJECT}#${(await kata(["create", `Ticket ${unique()}`, "--force-new", "--json"])).issue.short_id}`;
  const item = `${ticket}: work it`, other = title("Plain");
  const previous = list({ [item]: "pending", [other]: "pending" });
  await s.core.todo.mirror(s.ctx, previous);
  await kata(["delete", ticket, "--force", "--confirm", `DELETE ${ticket}`, "--json"]);
  const done = await s.core.todo.apply(s.ctx, "init", { list: [{ phase: "Tasks", items: [item, other] }], replace: true });
  expect(done.failed).toBeUndefined();
  expect(done.text).toContain(`ticket ${ticket} was deleted`);
  expect(await issuesTitled(item)).toHaveLength(0);
});

test("a session resumed after its project was renamed finds its plan and its ticket items again", async () => {
  const first = session();
  const ticket = `${PROJECT}#${(await kata(["create", `Ticket ${unique()}`, "--force-new", "--json"])).issue.short_id}`;
  const a = title("Parse"), renamed = `${PROJECT}-again`, toml = path.join(cwd, ".kata.toml"), before = readFileSync(toml, "utf8");
  const previous = list({ [a]: "pending", [`${ticket}: work it`]: "pending" });
  await first.core.todo.mirror(first.ctx, previous);
  await kata(["projects", "rename", PROJECT, renamed, "--json"]);
  try {
    writeFileSync(toml, before.replace(PROJECT, renamed));
    const next = session(undefined, { id: first.id, entries: first.entries });
    expect(await next.core.todo.listRefusal(next.ctx, previous, list({ [a]: "completed", [`${ticket}: work it`]: "pending" }))).toContain(`${renamed}#`);
    expect((await next.core.todo.apply(next.ctx, "view", {})).text).toContain(`${renamed}#${ticket.split("#")[1]}`);
  } finally {
    await kata(["projects", "rename", renamed, PROJECT, "--json"]);
    writeFileSync(toml, before);
  }
});

test("a step renamed after its parent was moved to another project is still refused while open", async () => {
  const first = session();
  const [a, target] = [title("Parse"), `moved-${unique()}`.replace(/[^a-z0-9-]/gi, "-").toLowerCase()];
  const previous = list({ [a]: "pending" });
  await first.core.todo.mirror(first.ctx, previous);
  const parent = (await kata(["show", await refOfTitle(a), "--json"])).parent.qualified_id;
  const short = (await issuesTitled(a))[0].short_id;
  await kata(["projects", "create", target, "--json"]);
  await kata(["move", parent, target, "--json"]);
  await retitle(`${target}#${short}`, title("Renamed"));
  const next = session(undefined, { id: first.id, entries: first.entries });
  expect(await next.core.todo.listRefusal(next.ctx, previous, list({ [a]: "completed" }))).toContain("kata close");
});

test("a new item sent finished is still refused when Kata cannot be read", async () => {
  let down = false;
  const { core, ctx, a, b } = await pair({ fault: () => down ? daemonUnavailable() : undefined });
  down = true;
  const next = list({ [a]: "pending", [b]: "pending", [title("Never made")]: "completed" });
  expect(await core.todo.listRefusal(ctx, list({ [a]: "pending", [b]: "pending" }), next)).toContain("add it as pending first");
});

test("a step renamed to a finished step's title is not that step", async () => {
  const { core, ctx, a, b, refA, refB } = await pair();
  await finish(refB);
  const previous = list({ [a]: "pending", [b]: "completed" });
  await core.todo.mirror(ctx, previous);
  await retitle(refA, b);
  expect(await core.todo.listRefusal(ctx, previous, list({ [a]: "in_progress", [b]: "completed" }))).toBeUndefined();
});

test("cancelling a step closes a restored copy of its issue too", async () => {
  const { core, ctx, a, b, refA } = await pair();
  await kata(["delete", refA, "--force", "--confirm", `DELETE ${refA}`, "--json"]);
  await core.todo.mirror(ctx, list({ [a]: "in_progress", [b]: "pending" }));
  await kata(["restore", refA, "--json"]);
  await core.todo.mirror(ctx, list({ [a]: "abandoned", [b]: "pending" }));
  expect((await issuesTitled(a)).map((issue: any) => issue.status)).toEqual(["closed", "closed"]);
});

test("a step whose issue was moved costs a later check no extra mirror pass", async () => {
  let parent = "", reads = 0;
  const { core, ctx, a, b, refA, refB } = await pair({ fault: args => { if (args[0] === "show" && args.includes(parent)) reads++; return undefined; } });
  parent = (await kata(["show", refB, "--json"])).parent.qualified_id;
  const started = list({ [a]: "in_progress", [b]: "pending" });
  const cost = async (phases: NativePhase[]) => { reads = 0; await core.todo.listRefusal(ctx, phases, phases); return reads; };
  const inStep = await cost(list({ [a]: "pending", [b]: "pending" }));
  await elsewhere(refA);
  await core.todo.mirror(ctx, started);
  expect(await cost(started)).toBe(inStep);
});

test("a project rename rewrites the refs a cut-off update recorded", async () => {
  const s = session();
  const a = title("Parse"), renamed = `${PROJECT}-cut`, toml = path.join(cwd, ".kata.toml"), before = readFileSync(toml, "utf8");
  s.core.todo.recovery.begin(list({ [a]: "pending" }));
  await s.core.todo.mirror(s.ctx, list({ [a]: "pending" }));
  await kata(["projects", "rename", PROJECT, renamed, "--json"]);
  try {
    writeFileSync(toml, before.replace(PROJECT, renamed));
    await s.core.todo.listRefusal(s.ctx, list({ [a]: "pending" }), list({ [a]: "completed" }));
    expect(s.core.todo.recovery.saved()?.refs?.[a]).toStartWith(`${renamed}#`);
  } finally {
    await kata(["projects", "rename", renamed, PROJECT, "--json"]);
    writeFileSync(toml, before);
  }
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

// Back as pending the list appends it; back in progress it starts the dropped issue.
for (const sent of ["pending", "in_progress"] as const) test(`a dropped step Kata refused to restore as ${sent} cannot be completed, and is called closed, not missing`, async () => {
  let failing = false;
  const step = title("Dropped");
  const s = session(args => failing && args[0] === "reopen" ? { code: 1, stdout: "", stderr: "reopen refused by the test" } : undefined);
  const other = title("Open");
  await s.core.todo.mirror(s.ctx, list({ [step]: "pending", [other]: "pending" }));
  const task = (await kata(["list", "--all", "--status", "all", "--json"])).issues.find((issue: any) => issue.title === step);
  await text(["close", `${PROJECT}#${task.short_id}`, "--wontfix", "--message", "Closed by the test so that the step is a dropped one the list then puts back."]);
  await s.core.todo.mirror(s.ctx, list({ [step]: "completed", [other]: "pending" }));
  failing = true;
  const back = list({ [step]: sent, [other]: "pending" });
  await s.core.todo.mirror(s.ctx, back);
  const said = await s.core.todo.result(s.ctx, back, { applies: true, plan: true });
  expect(said.notice).toContain(step);
  expect(said.plan).toContain(other);
  expect(await s.core.todo.listRefusal(s.ctx, back, list({ [step]: "completed", [other]: "pending" }))).toContain("still closed as wontfix");
});

test("a new plan's create Kata refuses for a step an earlier phase dropped is not called a failed restore", async () => {
  let failing = false;
  const step = title("Redrafted");
  const s = session(args => failing && args[0] === "create" && args.includes(step) ? { code: 1, stdout: "", stderr: "create refused by the test" } : undefined, { wholeList: true });
  const under = (name: string, status: "pending" | "completed"): NativePhase[] => [{ name, tasks: [{ content: step, status }] }];
  await s.core.todo.mirror(s.ctx, under("Build", "pending"));
  const task = (await kata(["list", "--all", "--status", "all", "--json"])).issues.find((issue: { title: string }) => issue.title === step);
  await text(["close", `${PROJECT}#${task.short_id}`, "--wontfix", "--message", "Closed by the test so that the step is a dropped one of an earlier plan."]);
  await s.core.todo.mirror(s.ctx, under("Build", "completed"));
  failing = true;
  await s.core.todo.mirror(s.ctx, under("Polish", "pending"));
  const refusal = await s.core.todo.listRefusal(s.ctx, under("Polish", "pending"), under("Polish", "completed"));
  expect(refusal).toContain(step);
  expect(refusal).not.toContain("wontfix");
});

test("KATA_REF keeps naming the parent after its project is renamed, also for a session bound later", async () => {
  const first = session();
  const a = title("Parse"), renamed = `${PROJECT}-moved`, toml = path.join(cwd, ".kata.toml"), before = readFileSync(toml, "utf8");
  const parent = `${PROJECT}#${(await kata(["create", title("Epic"), "--force-new", "--json"])).issue.short_id}`;
  const previous = list({ [a]: "pending" });
  process.env.KATA_REF = parent;
  try {
    await first.core.todo.mirror(first.ctx, previous);
    await kata(["projects", "rename", PROJECT, renamed, "--json"]);
    writeFileSync(toml, before.replace(PROJECT, renamed));
    for (let hook = 0; hook < 2; hook++) {
      const later = session(undefined, { id: first.id, entries: first.entries });
      expect(await later.core.todo.listRefusal(later.ctx, previous, list({ [a]: "completed" }))).toContain(`${renamed}#`);
    }
  } finally {
    delete process.env.KATA_REF;
    await kata(["projects", "rename", renamed, PROJECT, "--json"]);
    writeFileSync(toml, before);
  }
});

test("a todo result still waiting when another session is bound leaves that session its notices", async () => {
  let gate: Promise<void> | undefined, release = () => {};
  const id = `listref-${unique()}`, entries: any[] = [], others: any[] = [];
  const core = ompCore({ entries, executable: binary, exec: async (_file, args, opts) => { await gate; return run(args, opts.cwd, opts.timeout, undefined, opts.input); } });
  const ctx = { cwd, sessionManager: { getSessionId: () => id, getBranch: () => entries } };
  const next = { cwd, sessionManager: { getSessionId: () => `${id}-next`, getBranch: () => others } };
  const a = title("Parse");
  await core.todo.mirror(ctx, list({ [a]: "pending" }));
  const short = (await kata(["create", title("Closed ticket"), "--force-new", "--json"])).issue.short_id;
  await kata(["close", short, "--wontfix", "--message", "Closed in this test so that an item naming it is told of the closed ticket.", "--json"]);
  gate = new Promise(resolve => { release = resolve; });
  const stale = core.todo.result(ctx, list({ [a]: "in_progress" }), { applies: true });
  const bound = core.session.start(next);
  const named = list({ [`${PROJECT}#${short}: finish it`]: "pending" });
  const mirrored = core.todo.mirror(next, named);
  release();
  expect(await stale).toEqual({});
  await bound;
  await mirrored;
  expect((await core.todo.result(next, named, { applies: true })).notice).toContain("closed");
});
