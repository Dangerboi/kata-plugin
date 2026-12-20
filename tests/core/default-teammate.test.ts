import { expect, test } from "bun:test";
import { MINIMUM_VERSION } from "../../core/kata-cli";
import { createKataCore } from "../../core/kata-core";
import { nodePlatform } from "../../core/node-host";
import { digest } from "../../core/model";
import type { HostId } from "../../core/settings";
import { daemonWhoami, memoryDelegateStore } from "../support/kata-fixture";
import { testSettings } from "../support/core-settings";
import { delegatesFixture } from "./delegates-fixture";

// The teammate a main session writes as when KATA_TEAMMATE is unset: omp and pi take the name of the address they derive, `omp`/`pi` when none is derived; other hosts none.
function session(host: HostId, env: Record<string, string> = {}, variables: Record<string, string> = {}) {
  const calls: string[][] = [];
  const platform = { ...nodePlatform, env: { get: (name: string) => env[name], set: () => {} } };
  const core = createKataCore({
    platform, appendEntry() {}, delegateStore: memoryDelegateStore(), isMain: ctx => ctx.agent?.kind === "main",
    exec: async (_file, args) => {
      calls.push(args);
      if (args[0] === "version") return { code: 0, stdout: JSON.stringify({ kata_api_version: 1, version: MINIMUM_VERSION }), stderr: "" };
      if (args[0] === "whoami") return { code: 0, stdout: daemonWhoami("builder"), stderr: "" };
      return { code: 0, stdout: "{}", stderr: "" };
    },
  }, { settings: testSettings("kata", variables, host) });
  const ctx = { cwd: "/work/Parser Folder", agent: { kind: "main" }, sessionManager: { getSessionId: () => "sess-1", getBranch: () => [] } };
  const start = async () => { await core.session.start(ctx); await core.session.inboxReady(); };
  const teammateFlags = () => calls.filter(args => args[0] !== "version").map(args => args.includes("--teammate") ? args[args.indexOf("--teammate") + 1] : undefined);
  return { core, ctx, calls, start, teammateFlags };
}
const NAME = `omp-parser-folder-${digest("sess-1").slice(0, 6)}`;

test("an omp lead with no KATA_TEAMMATE takes its derived address's name, and the plugin's own Kata calls after the derive carry it", async () => {
  const s = session("omp");
  expect(s.core.session.teammate()).toBe("");
  await s.start();
  expect(s.core.session.address()).toBe(`builder/${NAME}`);
  expect(s.core.session.teammate()).toBe(NAME);
  const before = s.calls.length;
  await s.core.todo.apply(s.ctx, "init", { items: ["One"] });
  const after = s.calls.slice(before).filter(args => args[0] !== "version");
  expect(after.length).toBeGreaterThan(0);
  for (const args of after) expect(args).toContain(NAME);
  const whoami = s.calls.find(args => args[0] === "whoami")!;
  expect(whoami).not.toContain("--teammate");
});

test("pi names its lead the same way, with its own prefix", async () => {
  const s = session("pi");
  await s.start();
  expect(s.core.session.teammate()).toBe(`pi-parser-folder-${digest("sess-1").slice(0, 6)}`);
});

test("with the session inbox off the lead's teammate is the host name from the first call", async () => {
  const s = session("omp", {}, { KATA_OMP_SESSION_INBOX: "0" });
  await s.start();
  expect(s.core.session.address()).toBeUndefined();
  expect(s.core.session.teammate()).toBe("omp");
  expect(s.teammateFlags().filter(flag => flag !== undefined).every(flag => flag === "omp")).toBe(true);
  expect(s.teammateFlags()).toContain("omp");
});

test("an explicit KATA_TEAMMATE wins and the plugin adds no flag of its own: Kata reads the variable", async () => {
  const s = session("omp", { KATA_TEAMMATE: "chosen" });
  await s.start();
  expect(s.core.session.teammate()).toBe("chosen");
  expect(s.teammateFlags().every(flag => flag === undefined)).toBe(true);
});

test("a host that derives no default teammate keeps the lead without one", async () => {
  const s = session("claude");
  await s.start();
  expect(s.core.session.teammate()).toBe("");
  expect(s.teammateFlags().every(flag => flag === undefined)).toBe(true);
});

// A ticket the lead's own actor claimed from a shell, with no teammate: the default teammate does not lock the session out of it, an explicit one does.
const { lead, kata, ticketRef, fault } = delegatesFixture();
const startItem = async (variables: Record<string, string>, title: string, explicit?: string) => {
  const saved = process.env.KATA_TEAMMATE;
  delete process.env.KATA_TEAMMATE;
  if (explicit) process.env.KATA_TEAMMATE = explicit;
  const seen: string[][] = [];
  fault.refuse = async args => { seen.push(args); return undefined; };
  try {
    const a = lead(undefined, undefined, undefined, undefined, variables);
    await a.plan(["Own step"]);
    const ref = await ticketRef(title);
    await a.core.todo.apply(a.ctx, "append", { items: [`${ref}: ${title} step`] });
    await kata(["claim", ref, "--json"]);
    seen.length = 0;
    return { result: await a.core.todo.apply(a.ctx, "start", { task: `${title} step` }), seen };
  } finally {
    fault.refuse = undefined;
    if (saved === undefined) delete process.env.KATA_TEAMMATE; else process.env.KATA_TEAMMATE = saved;
  }
};

test("a teammate-less claim by the same actor is the session's own under the default teammate, whose writes carry it", async () => {
  const { result, seen } = await startItem({ KATA_OMP_SESSION_INBOX: "0" }, "Bare claim, default teammate");
  expect(result.failed, result.text).toBeFalsy();
  expect(seen.some(args => args[0] === "meta" && args.includes("--teammate") && args[args.indexOf("--teammate") + 1] === "omp")).toBe(true);
});

test("the same claim is refused when KATA_TEAMMATE is set explicitly", async () => {
  const { result } = await startItem({ KATA_OMP_SESSION_INBOX: "0" }, "Bare claim, explicit teammate", "chosen");
  expect(result.failed, result.text).toBeTruthy();
});
