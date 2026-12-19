import { expect, test } from "bun:test";
import { realKata, unique } from "../support/kata-fixture";
import { daemonUnavailable } from "../support/kata-errors";
import type { NativePhase } from "../../core/native-mirror";
import { ompCore } from "../support/core-host";

const PROJECT = "delegates-test";
const { binary, cwd, run, kata, text } = realKata({ prefix: "mirrec", author: "v2-builder", project: PROJECT, adopt: true });

type Exec = Parameters<typeof ompCore>[0]["exec"];
function session(wrap: (real: Exec) => Exec = real => real) {
  const id = `mirrec-${unique()}`, entries: any[] = [];
  const real: Exec = async (_file, args, opts) => run(args, opts.cwd, opts.timeout, undefined, opts.input);
  const core = ompCore({ entries, executable: binary, exec: wrap(real) });
  return { core, ctx: { cwd, sessionManager: { getSessionId: () => id, getBranch: () => entries } } };
}
const list = (statuses: Record<string, NativePhase["tasks"][number]["status"]>): NativePhase[] => [{ name: "Tasks", tasks: Object.entries(statuses).map(([content, status]) => ({ content, status })) }];
const title = (name: string) => `${name} ${unique()}`;
const issueOf = async (name: string) => (await kata(["list", "--all", "--status", "all", "--json"])).issues.find((issue: any) => issue.title === name);

test("a step the list moves from completed back to pending reopens its closed issue, with a record of the update kept", async () => {
  const { core, ctx } = session();
  const a = title("Parse");
  await core.todo.mirror(ctx, list({ [a]: "pending" }));
  const task = await issueOf(a);
  await text(["claim", `${PROJECT}#${task.short_id}`]);
  await text(["close", `${PROJECT}#${task.short_id}`, "--done", "--message", "Closed by the test to show a list may still reopen what it finished.", "--test", "true"]);
  for (const status of ["completed", "pending"] as const) {
    core.todo.recovery.begin(list({ [a]: status }));
    await core.todo.mirror(ctx, list({ [a]: status }));
  }
  expect((await issueOf(a)).status).toBe("open");
});

test("a replay that waited past its time says which steps have no issue, five titles and the rest counted, once", async () => {
  const slow = (real: Exec): Exec => async (file, args, opts) => { if (args[0] === "create") await Bun.sleep(150); return real(file, args, opts); };
  const { core, ctx } = session(slow);
  const names = Array.from({ length: 8 }, (_, at) => title(`Step ${at}`));
  const accepted = list(Object.fromEntries(names.map(name => [name, "pending" as const])));
  core.todo.recovery.begin(accepted);
  const first = await core.todo.recovery.recover(ctx, 30);
  for (const name of names.slice(0, 5)) expect(first.line).toContain(`"${name}"`);
  expect(first.line).toContain("and 3 more");
  expect(first.line).not.toContain(names[5]!);
  first.mark();
  expect((await core.todo.recovery.recover(ctx, 30)).line).toBeUndefined();
  // The replay itself goes on to the end, and leaves nothing to recover.
  await core.todo.mirror(ctx, accepted);
  expect(core.todo.recovery.settle()).toBe(true);
  for (const name of names) expect(await issueOf(name)).toBeDefined();
});

test("a replay while Kata is out of reach says nothing of the steps left out", async () => {
  const { core, ctx } = session(() => async () => daemonUnavailable());
  core.todo.recovery.begin(list({ [title("Parse")]: "pending" }));
  expect((await core.todo.recovery.recover(ctx, 2000)).line).toBeUndefined();
  expect(core.todo.recovery.saved()).toBeDefined();
});
