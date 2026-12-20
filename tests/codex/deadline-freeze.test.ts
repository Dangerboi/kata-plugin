import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import path from "node:path";
import { kataWrapper } from "../support/kata-wrapper";
import { realKata, unique } from "../support/kata-fixture";
import { ompCore } from "../support/core-host";
import type { NativePhase } from "../../core/native-mirror";

const { binary, cwd, run, kata, scratch } = realKata({ prefix: "freeze", author: "v2-builder", project: "delegates-test", adopt: true });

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

// A lead's hook that ends normally while a replay of a kept plan still runs: the hook's save is the last write of the process, so a step the replay starts after it would land in Kata with no `tried` mark.
test("a hook that ends while a plan replay is still running starts no further step after its save, and the record keeps the steps it did not run", async () => {
  const { withCore } = await import("../../plugins/codex/src/codex-runtime");
  const session = `freeze-hook-${unique()}`, data = path.join(scratch, `plugin-${session}`);
  const kw = kataWrapper(scratch, { target: binary, name: `freeze-${session}` });
  const names = Array.from({ length: 3 }, (_, at) => `Replay ${at} ${session}`);
  const phases: NativePhase[] = [{ name: "Tasks", tasks: names.map(content => ({ content, status: "pending" as const })) }];
  const before = ["PLUGIN_DATA", "KATA_CODEX_EXECUTABLE"].map(name => [name, process.env[name]] as const);
  Object.assign(process.env, { PLUGIN_DATA: data, KATA_CODEX_EXECUTABLE: kw.path });
  try {
    let replay: Promise<boolean> | undefined;
    await withCore({ hook_event_name: "UserPromptSubmit", session_id: session, cwd }, async (_core, ctx, _state, _save, root) => {
      kw.holdCalls("create");
      root.todo.recovery.begin(phases);
      replay = root.todo.mirror(ctx, phases);
      // The replay is inside its first create when the hook's work is done.
      for (let waited = 0; !kw.kataCalls().some(call => call.startsWith("create")) && waited < 100; waited++) await Bun.sleep(100);
    });
    kw.releaseCalls();
    expect(await replay).toBe(false);
    const made = (await kata(["list", "--all", "--status", "all", "--json"])).issues.filter((issue: any) => names.includes(issue.title)).map((issue: any) => issue.title);
    expect(made.length).toBeLessThanOrEqual(1);
    const saved = JSON.parse(readFileSync(path.join(data, "session", `${session}.json`), "utf8")).interrupted;
    expect(saved.list).toBeDefined();
    expect(Object.keys(saved.tried)).toEqual(expect.arrayContaining(made));
    expect(Object.keys(saved.landed).filter(content => !made.includes(content))).toEqual([]);
  } finally { kw.reset(); for (const [name, value] of before) value === undefined ? delete process.env[name] : process.env[name] = value; }
}, 60_000);
