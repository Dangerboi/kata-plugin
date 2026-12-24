import { expect, test } from "bun:test";
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { fileStore } from "../../plugins/codex/core/file-session";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { codexReal, E, CONFIGURED_HOME, hook, planFixture, hookStatus, attentionCalls, suppliedLead, recordOf, runAs, statusOf, endCalls, flag, idleFor, contextOf, askVersionAgain } from "./codex-host";

// The attention sweep under limits, locks, slow or unreachable Kata, and what status says of it.

const real = codexReal();

// The ending of a stale session's attention must not reach another live session of the same generation and issue: Kata keys the owner on the session too.
test("ending a stale session's attention with real Kata leaves the attention of another live session on the same ticket and generation", { timeout: 60000 }, async () => {
  const root = real.cwd, data = path.join(real.scratch, "plugin-stale-owner");
  const made = await real.run(["create", "Stale owner parent", "--agent", "--idempotency-key", "stale-owner-parent"], root, undefined, real.env);
  const ref = `codextest#${/OK create (\w+)/.exec(made.stdout)![1]}`;
  await real.run(["claim", ref], root, undefined, real.env);
  const env: NodeJS.ProcessEnv = { ...real.env, PLUGIN_DATA: data, KATA_CODEX_EXECUTABLE: real.binary, KATA_CODEX_CONTRACT: "on", KATA_REF: ref, KATA_SESSION_ID: "shared-launch" };
  const run = (session: string, event: Record<string, unknown>, as: NodeJS.ProcessEnv = env) => hook(root, as, { ...event, session_id: session, cwd: root });
  const attention = async () => { const m = JSON.parse((await real.run(["show", ref, "--json"], root, undefined, env)).stdout).issue.metadata ?? {}; return { state: m["work.attention"], session: m["work.attention_session"] }; };
  run("stale-a", E.start());
  run("live-b", E.start());
  expect(recordOf(data, "stale-a").entries[0].generation).toBe("shared-launch");
  expect(recordOf(data, "live-b").entries[0].generation).toBe("shared-launch");
  const before = await attention();
  expect(before.state).toBe("ok");
  idleFor(data, "stale-a", 100);
  // A third lead's SessionStart (one with no ticket of its own) ends the stale one with the real `attention-native end --session stale-a`.
  const { KATA_REF: _, ...unattended } = env;
  run("sweeper-c", E.start(), unattended);
  expect(recordOf(data, "stale-a")).toBeUndefined();
  expect(recordOf(data, "live-b")).toBeDefined();
  expect(await attention()).toMatchObject({ state: "ok" });
  run("live-b", E.end());
  expect((await attention()).state).toBe("needs-human");
});

test("a record another hook holds is skipped by the retry, not waited for, and tried at the next SessionStart", async () => {
  const f = suppliedLead("busy-a");
  const lockModule = path.resolve(import.meta.dir, "../../plugins/codex/core/file-session.ts");
  let holder: ChildProcess | undefined;
  try {
    flag(f.root, "end-down", true);
    runAs(f, "busy-a", E.start());
    runAs(f, "busy-a", E.end());
    flag(f.root, "end-down", false);
    holder = spawn("bun", ["-e", `const { fileStore } = await import(${JSON.stringify(lockModule)}); await fileStore(${JSON.stringify(path.join(f.root, "attention"))}).acquire("busy-a", 5000); console.log("held"); setInterval(() => {}, 1000);`], { stdio: ["ignore", "pipe", "inherit"] });
    await new Promise<void>(resolve => holder!.stdout!.once("data", () => resolve()));
    expect(runAs(f, "busy-b", E.start()).status).toBe(0);
    expect(endCalls(f.root)).toHaveLength(1);
    expect(recordOf(f.root, "busy-a")).toBeDefined();
    holder.kill();
    await new Promise(resolve => holder!.once("exit", resolve));
    runAs(f, "busy-c", E.start());
    expect(endCalls(f.root)).toHaveLength(2);
    expect(recordOf(f.root, "busy-a")).toBeUndefined();
  } finally { holder?.kill(); f.close(); }
}, 20_000);

test("a SessionEnd that runs out of time waiting for the session's lock has still recorded its end, which a later SessionStart makes", async () => {
  const f = suppliedLead("locked-end");
  try {
    f.run(E.start());
    const lock = await fileStore(path.join(f.root, "session")).acquire("locked-end", 1000);
    try {
      const end = f.run(E.end());
      expect(end.status).toBe(0);
      expect(end.stderr).toContain("skipped the SessionEnd hook");
    } finally { await lock.release(); }
    expect(endCalls(f.root)).toHaveLength(0);
    expect(recordOf(f.root, "locked-end").entries[0].ending).toMatchObject({ attempts: 0 });
    runAs(f, "after-lock", E.start());
    expect(endCalls(f.root)).toHaveLength(1);
    expect(recordOf(f.root, "locked-end")).toBeUndefined();
  } finally { f.close(); }
}, 20_000);

test("the attention record is written before the start call, so a start that outlives its hook still gets its end", () => {
  const f = suppliedLead("cut-start");
  try {
    flag(f.root, "slow-attention", true);
    f.env.KATA_CODEX_HOOK_BUDGET_MS = "2500";
    const start = f.run(E.start());
    expect(start.status).toBe(0);
    expect(recordOf(f.root, "cut-start").entries).toMatchObject([{ ref: "demo#par1", generation: "codex-cut-start" }]);
    flag(f.root, "slow-attention", false);
    f.run(E.end());
    expect(endCalls(f.root)).toHaveLength(1);
    expect(recordOf(f.root, "cut-start")).toBeUndefined();
  } finally { f.close(); }
}, 20_000);

test("a resume that qualifies the ref its first start held bare does not leave the first start's end to close the new session", () => {
  const f = suppliedLead("requalify");
  try {
    f.env.KATA_REF = "par1";
    flag(f.root, "fail-attention", true);
    f.run(E.start());
    f.run(E.end());
    flag(f.root, "fail-attention", false);
    expect(endCalls(f.root)).toHaveLength(1);
    f.env.KATA_REF = "demo#par1";
    f.run(E.resume());
    // The old end goes with the new start for the same issue; nothing ends it after.
    f.run(E.prompt({ prompt: "go" }));
    expect(endCalls(f.root)).toHaveLength(1);
    expect(recordOf(f.root, "requalify").entries).toHaveLength(1);
    expect(recordOf(f.root, "requalify").entries[0].ending).toBeUndefined();
  } finally { f.close(); }
});

test("a resume with another KATA_REF ends the first one's owed end before the new start", () => {
  const f = suppliedLead("other-ref");
  try {
    f.run(E.start());
    flag(f.root, "end-down", true);
    f.run(E.end());
    flag(f.root, "end-down", false);
    f.env.KATA_REF = "demo#zz99";
    f.run(E.resume());
    const calls = attentionCalls(f.root).map(call => call.split(" ")[4] + ":" + call.match(/--ref (\S+)/)![1]);
    expect(calls).toEqual(["start:demo#par1", "end:demo#par1", "end:demo#par1", "start:demo#zz99"]);
  } finally { f.close(); }
});

test("an end owed under the old generation is ended under it after KATA_SESSION_ID changed, and the new start has its own", () => {
  const f = suppliedLead("new-generation");
  try {
    f.run(E.start());
    flag(f.root, "end-down", true);
    f.run(E.end());
    flag(f.root, "end-down", false);
    f.env.KATA_SESSION_ID = "launcher-new";
    f.run(E.resume());
    expect(attentionCalls(f.root).map(call => call.split(" ")[0])).toEqual(["KATA_SESSION_ID=codex-new-generation", "KATA_SESSION_ID=codex-new-generation", "KATA_SESSION_ID=codex-new-generation", "KATA_SESSION_ID=launcher-new"]);
  } finally { f.close(); }
});

test("a forked session has a record of its own, and the original's owed end is not touched by it", () => {
  const f = suppliedLead("fork-parent");
  try {
    f.run(E.start());
    runAs(f, "fork-child", E.start());
    expect(recordOf(f.root, "fork-parent").entries).toHaveLength(1);
    expect(recordOf(f.root, "fork-child").entries[0].generation).toBe("codex-fork-child");
    runAs(f, "fork-child", E.end());
    expect(recordOf(f.root, "fork-parent").entries[0].ending).toBeUndefined();
    expect(recordOf(f.root, "fork-child")).toBeUndefined();
  } finally { f.close(); }
});

test("a record another hook holds through a long end call does not keep SessionEnd from marking the end owed", async () => {
  const f = suppliedLead("held-end");
  const lockModule = path.resolve(import.meta.dir, "../../plugins/codex/core/file-session.ts");
  let holder: ChildProcess | undefined;
  try {
    f.run(E.start());
    holder = spawn("bun", ["-e", `const { fileStore } = await import(${JSON.stringify(lockModule)}); await fileStore(${JSON.stringify(path.join(f.root, "attention"))}).acquire("held-end", 5000); console.log("held"); setInterval(() => {}, 1000);`], { stdio: ["ignore", "pipe", "inherit"] });
    await new Promise<void>(resolve => holder!.stdout!.once("data", () => resolve()));
    f.env.KATA_CODEX_HOOK_BUDGET_MS = "2500";
    expect(f.run(E.end()).status).toBe(0);
    expect(endCalls(f.root)).toHaveLength(0);
    holder.kill();
    await new Promise(resolve => holder!.once("exit", resolve));
    expect(statusOf(f)).toMatch(/^pending end +demo#par1 \(session held-end/m);
    delete f.env.KATA_CODEX_HOOK_BUDGET_MS;
    runAs(f, "held-next", E.start());
    expect(endCalls(f.root)).toHaveLength(1);
    expect(recordOf(f.root, "held-end")).toBeUndefined();
  } finally { holder?.kill(); f.close(); }
}, 20_000);

test("a resumed start that cannot take its record's lock says the session runs without attention, on stderr and in status", async () => {
  const f = suppliedLead("held-start");
  const lockModule = path.resolve(import.meta.dir, "../../plugins/codex/core/file-session.ts");
  let holder: ChildProcess | undefined;
  try {
    f.run(E.start());
    holder = spawn("bun", ["-e", `const { fileStore } = await import(${JSON.stringify(lockModule)}); await fileStore(${JSON.stringify(path.join(f.root, "attention"))}).acquire("held-start", 8000); console.log("held"); setInterval(() => {}, 1000);`], { stdio: ["ignore", "pipe", "inherit"] });
    await new Promise<void>(resolve => holder!.stdout!.once("data", () => resolve()));
    const resumed = f.run(E.resume());
    expect(resumed.stderr).toContain("session held-start runs without it");
    expect(statusOf(f)).toContain("attention notice");
  } finally { holder?.kill(); f.close(); }
}, 20_000);

test("with KATA_CODEX_CONTRACT off no attention folder is made, and a record from when it was on is still swept", () => {
  const f = planFixture("off-switch", false);
  try {
    f.env.KATA_REF = "demo#par1";
    f.run(E.start());
    f.run(E.end());
    runAs(f, "off-other", E.start());
    expect(existsSync(path.join(f.root, "attention"))).toBe(false);
    mkdirSync(path.join(f.root, "attention"), { recursive: true });
    writeFileSync(path.join(f.root, "attention", "old.json"), JSON.stringify({ version: 1, session: "old", entries: [{ ref: "demo#par1", cwd: f.root, generation: "codex-old", startedAt: 1, ending: { at: Date.now(), attempts: 0 } }] }));
    runAs(f, "off-third", E.start());
    expect(endCalls(f.root)).toHaveLength(1);
  } finally { f.close(); }
});

test("a sweep gives a call no more than the hook has left, and skips it when that is too little, however high KATA_HTTP_TIMEOUT is", () => {
  const f = suppliedLead("budget-a");
  try {
    f.run(E.start());
    flag(f.root, "end-down", true);
    f.run(E.end());
    flag(f.root, "end-down", false);
    Object.assign(f.env, { KATA_HTTP_TIMEOUT: "9s", KATA_CODEX_HOOK_BUDGET_MS: "3000" });
    runAs(f, "budget-b", E.start());
    expect(endCalls(f.root)).toHaveLength(1);
    expect(recordOf(f.root, "budget-a")).toBeDefined();
    delete f.env.KATA_CODEX_HOOK_BUDGET_MS;
    runAs(f, "budget-c", E.start());
    expect(endCalls(f.root)).toHaveLength(2);
  } finally { f.close(); }
});

test("an end owed for more than a week is dropped and said at a SessionStart whatever KATA_HTTP_TIMEOUT is", () => {
  const f = suppliedLead("drop-high");
  try {
    mkdirSync(path.join(f.root, "attention"), { recursive: true });
    writeFileSync(path.join(f.root, "attention", "ancient.json"), JSON.stringify({ version: 1, session: "ancient", entries: [{ ref: "demo#par1", cwd: f.root, generation: "g", startedAt: 1, ending: { at: Date.now() - 8 * 86_400_000, attempts: 1 } }] }));
    Object.assign(f.env, { KATA_HTTP_TIMEOUT: "9s", KATA_CODEX_HOOK_BUDGET_MS: "3000" });
    const start = f.run(E.start());
    expect(JSON.parse(start.stdout).systemMessage).toContain("(session ancient) is still not ended");
    expect(recordOf(f.root, "ancient")).toBeUndefined();
    expect(endCalls(f.root)).toHaveLength(0);
  } finally { f.close(); }
});

test("a resume that must end an older generation first still runs its own start and delivers the SessionStart context when Kata is slow", () => {
  const f = suppliedLead("slow-resume");
  try {
    f.run(E.start());
    flag(f.root, "end-down", true);
    f.run(E.end());
    flag(f.root, "end-down", false);
    writeFileSync(path.join(f.root, "slow-end"), "4");
    Object.assign(f.env, { KATA_SESSION_ID: "launcher-slow", KATA_CODEX_HOOK_BUDGET_MS: "7000" });
    const began = Date.now();
    const resumed = f.run(E.resume());
    // The capped end is killed at what the hook has left (about 1.5 s here), not run for its 4 s (about 3.2 s with the whole hook).
    expect(Date.now() - began).toBeLessThan(2_500);
    expect(contextOf(resumed.stdout)).toContain("Fake contract");
    expect(attentionCalls(f.root).filter(c => c.split(" ")[4] === "start").at(-1)).toStartWith("KATA_SESSION_ID=launcher-slow");
  } finally { f.close(); }
}, 30_000);

test("a resume whose own settle had no room never ends its old entry after the start: the next SessionStart does", () => {
  const f = suppliedLead("order-own");
  try {
    f.run(E.start());
    flag(f.root, "end-down", true);
    f.run(E.end());
    flag(f.root, "end-down", false);
    Object.assign(f.env, { KATA_REF: "demo#other1", KATA_HTTP_TIMEOUT: "9s" });
    f.run(E.resume());
    const kinds = () => attentionCalls(f.root).map(c => `${c.split(" ")[4]} ${c.match(/--ref (\S+)/)![1]}`);
    expect(kinds().slice(kinds().lastIndexOf("start demo#other1") + 1).filter(c => c.startsWith("end"))).toEqual([]);
    expect(recordOf(f.root, "order-own").entries.map((e: { ref: string }) => e.ref)).toContain("demo#par1");
    delete f.env.KATA_HTTP_TIMEOUT;
    f.run(E.resume());
    expect(kinds()).toContain("end demo#par1");
  } finally { f.close(); }
}, 30_000);

test("a bare ref resolved in another project's folder is not the issue a qualified ref of this project names", async () => {
  const dirs = ["x", "y"].map(name => { const dir = mkdtempSync(path.join(os.tmpdir(), `kata-codex-proj-${name}-`)); writeFileSync(path.join(dir, ".kata.toml"), `version = 1\n[project]\nname = "${name}"\n`); return dir; });
  try {
    const { sameIssue } = await import("../../plugins/codex/src/attention-record");
    expect(await sameIssue({ ref: "abcd", cwd: dirs[1]! }, { ref: "x#abcd", cwd: dirs[0]! })).toBe(false);
    expect(await sameIssue({ ref: "abcd", cwd: dirs[0]! }, { ref: "x#abcd", cwd: dirs[1]! })).toBe(true);
  } finally { for (const dir of dirs) rmSync(dir, { recursive: true, force: true }); }
});

test("an end that times out counts as Kata not reachable: it stays owed and is retried, not dropped as refused", () => {
  const f = suppliedLead("slow-end-lead");
  try {
    f.run(E.start());
    writeFileSync(path.join(f.root, "slow-end"), "4");
    f.run(E.end());
    expect(recordOf(f.root, "slow-end-lead").entries[0].ending).toMatchObject({ attempts: 1 });
    expect(statusOf(f)).not.toContain("attention notice");
  } finally { f.close(); }
}, 20_000);

test("a SessionEnd whose Kata version check is slow counts its end as unreachable before the hook's own deadline", () => {
  const f = suppliedLead("slow-probe");
  try {
    f.run(E.start());
    // On its last attempt: the end the bound counts as an outage is dropped at once, which a hook cut off at its deadline (the attempt saved, the call still waiting) never gets to do.
    const file = path.join(f.root, "attention", "slow-probe.json");
    const record = JSON.parse(readFileSync(file, "utf8"));
    record.entries[0].ending = { at: Date.now(), attempts: 2 };
    writeFileSync(file, JSON.stringify(record));
    writeFileSync(path.join(f.root, "slow-version"), "5");
    askVersionAgain(f.root);
    const ended = f.run(E.end());
    expect(ended.status).toBe(0);
    expect(recordOf(f.root, "slow-probe")).toBeUndefined();
    expect(endCalls(f.root)).toHaveLength(0);
  } finally { f.close(); }
}, 20_000);

test("a hook cut off during its end call has used the attempt and leaves the end owed", () => {
  const f = suppliedLead("cut-end");
  try {
    f.run(E.start());
    writeFileSync(path.join(f.root, "slow-end"), "4");
    f.env.KATA_CODEX_HOOK_BUDGET_MS = "2500";
    expect(f.run(E.end()).status).toBe(0);
    expect(recordOf(f.root, "cut-end").entries[0].ending).toMatchObject({ attempts: 1 });
  } finally { f.close(); }
}, 20_000);

test("the sweep takes this session's owed end first among three records competing for two slots", () => {
  const f = planFixture("rank-own", false);
  try {
    f.env.KATA_REF = "demo#par1";
    mkdirSync(path.join(f.root, "attention"), { recursive: true });
    for (const [id, at] of [["rank-a", 1], ["rank-b", 2], ["rank-own", 3]] as const) writeFileSync(path.join(f.root, "attention", `${id}.json`), JSON.stringify({ version: 1, session: id, entries: [{ ref: "demo#par1", cwd: f.root, generation: `g-${id}`, startedAt: 1, ending: { at: Date.now() - at, attempts: 0 } }] }));
    runAs(f, "rank-own", E.resume());
    const tried = attentionCalls(f.root).map(c => c.match(/--session (\S+)/)![1]);
    expect(tried).toHaveLength(2);
    expect(tried[0]).toBe("rank-own");
  } finally { f.close(); }
});

test("Kata's hook with the start at user scope and the end at project scope is complete, and the plugin writes nothing", () => {
  const f = planFixture("split-scopes", false);
  try {
    writeFileSync(path.join(f.root, "hook-status"), hookStatus(true, true, false));
    writeFileSync(path.join(f.root, "hook-status-project"), JSON.stringify({ harnesses: [{ harness: "codex", configured: { contract: false, attention_start: false, attention_end: true } }] }));
    Object.assign(f.env, { KATA_CODEX_CONTRACT: "on", KATA_REF: "demo#par1" });
    f.run(E.start());
    f.run(E.end());
    expect(attentionCalls(f.root)).toEqual([]);
    expect(existsSync(path.join(f.root, "attention"))).toBe(false);
    expect(String(JSON.parse(f.run(E.resume()).stdout).systemMessage ?? "")).not.toContain("in part");
  } finally { f.close(); }
});

test("status lists an entry at its last attempt as one that will be dropped", () => {
  const f = suppliedLead("last-attempt");
  try {
    mkdirSync(path.join(f.root, "attention"), { recursive: true });
    writeFileSync(path.join(f.root, "attention", "last.json"), JSON.stringify({ version: 1, session: "last", entries: [{ ref: "demo#par1", cwd: f.root, generation: "g", startedAt: 1, ending: { at: Date.now(), attempts: 3 } }] }));
    expect(statusOf(f)).toMatch(/^pending end .*dropped at the next lead SessionStart/m);
  } finally { f.close(); }
});

test("status lists every attention end still owed with the command that ends it by hand", () => {
  const f = suppliedLead("status-owed");
  try {
    f.run(E.start());
    flag(f.root, "end-down", true);
    f.run(E.end());
    const out = spawnSync("sh", ["plugins/codex/src/run.sh", "status", "--data", f.root], { cwd: path.resolve(import.meta.dir, "../.."), encoding: "utf8", env: { ...f.env, CODEX_HOME: CONFIGURED_HOME } }).stdout;
    expect(out).toMatch(/^pending end +demo#par1 \(session status-owed, 1 of 3 attempts, .*\) — retried at a later SessionStart; to end it now: cd '.*' && KATA_SESSION_ID='codex-status-owed' kata agent-hook attention-native codex end --session 'status-owed' --ref 'demo#par1'$/m);
  } finally { f.close(); }
});
