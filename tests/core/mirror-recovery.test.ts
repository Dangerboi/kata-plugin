import { expect, test } from "bun:test";
import { realKata, unique } from "../support/kata-fixture";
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
