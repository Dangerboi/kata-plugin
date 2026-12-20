import { expect, test } from "bun:test";
import { realKata, unique } from "../support/kata-fixture";
import { ompCore } from "../support/core-host";
import type { NativePhase } from "../../core/native-mirror";

const { binary, cwd, run, kata } = realKata({ prefix: "freeze", author: "v2-builder", project: "delegates-test", adopt: true });

// A Codex hook saves its record at its deadline and then exits: a create that starts after that save lands in Kata with no `tried` mark in the saved record, so a later pass could reopen it.
test("a mirror pass stops starting creates once the host's deadline save has begun, so the saved record covers every issue made", async () => {
  const id = `freeze-${unique()}`, entries: any[] = [];
  const names = Array.from({ length: 3 }, (_, at) => `Freeze ${at} ${unique()}`);
  let creates = 0;
  let core: ReturnType<typeof ompCore>;
  const exec = async (_file: string, args: string[], opts: any) => {
    if (args[0] === "create" && names.some(name => args.includes(name))) {
      creates++;
      // The deadline arrives while the first create is still answering.
      core.todo.recovery.freeze();
      await Bun.sleep(100);
    }
    return run(args, opts.cwd, opts.timeout, undefined, opts.input);
  };
  core = ompCore({ entries, executable: binary, exec });
  const ctx = { cwd, sessionManager: { getSessionId: () => id, getBranch: () => entries } };
  const phases: NativePhase[] = [{ name: "Tasks", tasks: names.map(content => ({ content, status: "pending" as const })) }];
  core.todo.recovery.begin(phases);
  await core.todo.mirror(ctx, phases);
  const made = (await kata(["list", "--all", "--status", "all", "--json"])).issues.filter((issue: any) => names.includes(issue.title)).map((issue: any) => issue.title);
  expect(creates).toBe(1);
  expect(made).toEqual([names[0]]);
  expect(Object.keys(core.todo.recovery.saved()!.tried)).toEqual([names[0]]);
});
