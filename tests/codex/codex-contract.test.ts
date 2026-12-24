import { expect, test } from "bun:test";
import { PLUGIN_VERSION } from "../../plugins/codex/core/version";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { E, hook, planFixture, statusFixture, hookStatus, attentionCalls, contextOf } from "./codex-host";

// The status command and the contract and attention the plugin supplies beside Kata's own hook.

test("status prints one row per check with the fix beside each failing one", () => {
  const f = statusFixture({ version: "0.23.0", contract: false, attention: false, config: "[features]\nx = 1\n" });
  try {
    const out = f.status();
    expect(out).toContain(`kata-codex ${PLUGIN_VERSION}`);
    expect(out).toMatch(/^bun +\d+\.\d+\.\d+$/m);
    expect(out).toMatch(/^kata +0\.23\.0 — below the minimum 0\.24\.0\. Upgrade Kata and retry\.$/m);
    expect(out).toMatch(/^contract hook +none — run kata agent-hook install codex$/m);
    expect(out).toMatch(/^attention hook +none — run kata agent-hook install codex$/m);
    expect(out).toContain(`no — set [tools.update_plan] enabled = true in ${path.join(f.home, "config.toml")} and restart Codex`);
    expect(out).toMatch(/^last hook +hooks never ran — trust them in \/hooks and check that bun is on PATH$/m);
    expect(out).toContain(`${f.data} (0 session files)`);
  } finally { f.close(); }
});

test("status with everything set shows the resolved state directory and the last hook after one ran", () => {
  const f = statusFixture();
  try {
    expect(hook(f.root, f.env, E.prompt({ session_id: "status-lead", cwd: f.root })).status).toBe(0);
    expect(JSON.parse(readFileSync(path.join(f.data, "last-hook.json"), "utf8"))).toMatchObject({ event: "UserPromptSubmit", at: expect.any(Number) });
    const out = f.status();
    expect(out).toMatch(/^kata +0\.26\.0$/m);
    expect(out).toMatch(/^contract hook +kata hook \(user\)$/m);
    expect(out).toMatch(/^attention hook +kata hook \(user\)$/m);
    expect(out).toMatch(/^update_plan +yes \(/m);
    expect(out).toContain(`${f.data} (1 session files)`);
    expect(out).toMatch(/^last hook +UserPromptSubmit \d+ s ago$/m);
    expect(out).not.toMatch(/never ran|required|run kata/);
  } finally { f.close(); }
});

test("status names a half-installed attention hook, the missing direction and the repair, with the switch on or off", () => {
  const f = statusFixture({ end: false });
  try {
    const row = /^attention hook +kata hook \(user\), end missing — run kata agent-hook install codex, then trust it in \/hooks$/m;
    expect(f.status()).toMatch(row);
    expect(f.status([], { KATA_CODEX_CONTRACT: "on" })).toMatch(/^attention +kata hook \(user\), end missing — run kata agent-hook install codex, then trust it in \/hooks; the plugin supplies none$/m);
  } finally { f.close(); }
});

test("status reads Kata's hook installed without the contract as attention only, with the switch or the install that adds the contract", () => {
  const f = statusFixture({ contract: false });
  try {
    const out = f.status();
    expect(out).toMatch(/^contract hook +attention only \(user\) — set KATA_CODEX_CONTRACT=on, or run kata agent-hook install codex$/m);
    expect(out).toMatch(/^attention hook +kata hook \(user\)$/m);
    // With the switch on, the rows name who supplies each feature.
    const on = f.status([], { KATA_CODEX_CONTRACT: "on" });
    expect(on).toMatch(/^contract +plugin$/m);
    expect(on).toMatch(/^attention +kata hook \(user\)$/m);
    expect(on).toMatch(/^inbox +plugin$/m);
  } finally { f.close(); }
});

test("With KATA_CODEX_CONTRACT on and no Kata hook, the lead gets the contract once per context and KATA_REF's attention starts and ends under one generation", () => {
  const f = planFixture("supply-lead", false);
  try {
    writeFileSync(path.join(f.root, "hook-status"), hookStatus(false, false));
    Object.assign(f.env, { KATA_CODEX_CONTRACT: "on", KATA_REF: "demo#par1" });
    delete f.env.KATA_SESSION_ID;
    const start = f.run(E.start());
    expect(start.status).toBe(0);
    expect(contextOf(start.stdout)).toContain("Fake contract");
    expect(JSON.parse(start.stdout).systemMessage ?? "").not.toContain("hook");
    expect(contextOf(f.idle(E.prompt({ prompt: "Continue" })).stdout)).not.toContain("Fake contract");
    // A child never gets the lead's contract, and its own start and end write no attention.
    expect(contextOf(f.start("child-a").stdout)).not.toContain("Fake contract");
    expect(f.run(E.end({ agent_id: "child-a" })).status).toBe(0);
    // A compaction leaves the model without it: the next prompt carries it again.
    f.run(E.compact());
    expect(contextOf(f.idle(E.prompt({ prompt: "Go on" })).stdout)).toContain("Fake contract");
    expect(f.run(E.end()).status).toBe(0);
    const calls = attentionCalls(f.root);
    expect(calls).toHaveLength(2);
    expect(calls[0]).toStartWith("KATA_SESSION_ID=codex-supply-lead agent-hook attention-native codex start --session supply-lead --ref demo#par1");
    expect(calls[1]).toStartWith("KATA_SESSION_ID=codex-supply-lead agent-hook attention-native codex end --session supply-lead --ref demo#par1");
  } finally { f.close(); }
});

test("With KATA_CODEX_CONTRACT on, Kata is asked for the contract only while the lead's context lacks it, and the switch turned off stops it", () => {
  const f = planFixture("contract-due", false);
  try {
    writeFileSync(path.join(f.root, "hook-status"), hookStatus(false, false));
    f.env.KATA_CODEX_CONTRACT = "on";
    const fetches = () => f.log().filter(line => line.startsWith("agent-contract-hook")).length;
    expect(contextOf(f.run(E.start()).stdout)).toContain("Fake contract");
    const fetched = fetches();
    for (const prompt of ["one", "two", "three"]) expect(contextOf(f.idle(E.prompt({ prompt })).stdout)).not.toContain("Fake contract");
    expect(fetches()).toBe(fetched);
    // Turned off after the start decided: a reset context gets no contract from the plugin.
    f.run(E.compact());
    f.env.KATA_CODEX_CONTRACT = "off";
    expect(contextOf(f.idle(E.prompt({ prompt: "after" })).stdout)).not.toContain("Fake contract");
    expect(fetches()).toBe(fetched);
  } finally { f.close(); }
});

test("With KATA_CODEX_CONTRACT on, the attention the plugin started is ended at SessionEnd whatever a later SessionStart decided, and a failed start still gets its end", () => {
  const f = planFixture("attended-lead", false);
  try {
    Object.assign(f.env, { KATA_CODEX_CONTRACT: "on", KATA_REF: "demo#par1" });
    writeFileSync(path.join(f.root, "hook-status"), hookStatus(false, false));
    // The first start fails (Kata down); a resume starts again, as Kata's own hook would.
    writeFileSync(path.join(f.root, "fail-attention"), "");
    f.run(E.start());
    rmSync(path.join(f.root, "fail-attention"));
    f.run(E.resume());
    // A later resume reads an unclear status: it is told, starts nothing, and does not cancel the end.
    writeFileSync(path.join(f.root, "hook-status"), "not json");
    const unclear = f.run(E.resume());
    expect(JSON.parse(unclear.stdout).systemMessage).toContain("it is unclear whether Kata's codex hook supplies session attention");
    f.run(E.end());
    expect(attentionCalls(f.root).map(call => call.split(" ")[4])).toEqual(["start", "start", "end"]);
  } finally { f.close(); }
});

test("With KATA_CODEX_CONTRACT on, a session resumed in another project's folder with a short KATA_REF starts and ends its attention on the qualified parent it kept", () => {
  const f = planFixture("kept-lead");
  const other = mkdtempSync(path.join(os.tmpdir(), "kata-codex-other-"));
  try {
    writeFileSync(path.join(other, ".kata.toml"), 'version = 1\n[project]\nname = "elsewhere"\n');
    writeFileSync(path.join(f.root, "hook-status"), hookStatus(false, false));
    Object.assign(f.env, { KATA_CODEX_CONTRACT: "on", KATA_REF: "par1" });
    delete f.env.KATA_SESSION_ID;
    f.run(E.start());
    f.run(E.end());
    rmSync(path.join(f.root, "attention-calls"));
    const there = (event: Record<string, unknown>) => hook(f.root, f.env, { ...event, session_id: "kept-lead", cwd: other });
    there(E.start());
    there(E.end());
    const refs = attentionCalls(f.root).map(call => call.match(/--ref (\S+)/)![1]);
    expect(refs).toEqual(["demo#par1", "demo#par1"]);
  } finally { f.close(); rmSync(other, { recursive: true, force: true }); }
});

test("With KATA_CODEX_CONTRACT on, an inherited KATA_SESSION_ID is the attention generation, and no KATA_REF writes no attention", () => {
  const f = planFixture("inherit-lead", false);
  try {
    writeFileSync(path.join(f.root, "hook-status"), hookStatus(false, false));
    Object.assign(f.env, { KATA_CODEX_CONTRACT: "on", KATA_REF: "demo#par1", KATA_SESSION_ID: "launcher-7" });
    f.run(E.start());
    f.run(E.end());
    expect(attentionCalls(f.root).map(call => call.split(" ").slice(0, 4).join(" "))).toEqual(["KATA_SESSION_ID=launcher-7 agent-hook attention-native codex", "KATA_SESSION_ID=launcher-7 agent-hook attention-native codex"]);
    rmSync(path.join(f.root, "attention-calls"));
    delete f.env.KATA_REF;
    f.run(E.start({ session_id: "inherit-other" }));
    f.run(E.end({ session_id: "inherit-other" }));
    expect(attentionCalls(f.root)).toEqual([]);
  } finally { f.close(); }
});

test("With KATA_CODEX_CONTRACT on, each feature Kata's hook supplies stays Kata's, and an unclear answer is told and supplied by nobody", () => {
  // An entry Kata no longer counts (written before Kata 0.27.0) is outdated for both features.
  const outdated = JSON.stringify({ harnesses: [{ harness: "codex", configured: { contract: false, attention_start: false, attention_end: true }, user: { entries: [{ kind: "contract", event: "SessionStart" }, { kind: "attention", event: "SessionStart" }] } }] });
  const cases = [
    { name: "attention only", status: hookStatus(false, true), contract: true, attention: false, warned: false },
    { name: "full hook", status: hookStatus(true, true), contract: false, attention: false, warned: false },
    { name: "unreadable status", status: "not json", contract: false, attention: false, warned: true },
    { name: "outdated hook", status: outdated, contract: false, attention: false, warned: true },
  ];
  for (const each of cases) {
    const f = planFixture(`split-${each.name.replace(/ /g, "-")}`, false);
    try {
      writeFileSync(path.join(f.root, "hook-status"), each.status);
      Object.assign(f.env, { KATA_CODEX_CONTRACT: "on", KATA_REF: "demo#par1" });
      const start = f.run(E.start());
      expect(contextOf(start.stdout).includes("Fake contract"), each.name).toBe(each.contract);
      const warning = start.stdout ? String(JSON.parse(start.stdout).systemMessage ?? "") : "";
      expect(warning.includes("it is unclear whether Kata's codex hook supplies the Kata contract"), each.name).toBe(each.warned);
      expect(warning.includes("it is unclear whether Kata's codex hook supplies session attention"), each.name).toBe(each.warned);
      f.run(E.end());
      expect(attentionCalls(f.root).length > 0, each.name).toBe(each.attention);
    } finally { f.close(); }
  }
});

test("With KATA_CODEX_CONTRACT on, a Kata hook missing one attention direction is told at SessionStart and the plugin supplies neither half", () => {
  for (const [name, status] of [["start only", hookStatus(true, true, false)], ["end only", hookStatus(true, false, true)]] as const) {
    const f = planFixture(`partial-${name.replace(" ", "-")}`, false);
    try {
      writeFileSync(path.join(f.root, "hook-status"), status);
      Object.assign(f.env, { KATA_CODEX_CONTRACT: "on", KATA_REF: "demo#par1" });
      const start = f.run(E.start());
      const warning = String(JSON.parse(start.stdout).systemMessage ?? "");
      expect(warning, name).toContain("writes session attention only in part");
      expect(warning, name).toContain(`${name === "start only" ? "end" : "start"} missing — run kata agent-hook install codex, then trust it in /hooks`);
      f.run(E.end());
      expect(attentionCalls(f.root), name).toEqual([]);
    } finally { f.close(); }
  }
});

test("With KATA_CODEX_CONTRACT off, a half-installed Kata hook is no SessionStart notice and the plugin writes no attention", () => {
  const f = planFixture("partial-off", false);
  try {
    writeFileSync(path.join(f.root, "hook-status"), hookStatus(true, true, false));
    f.env.KATA_REF = "demo#par1";
    const start = f.run(E.start());
    expect(String(start.stdout ? JSON.parse(start.stdout).systemMessage ?? "" : "")).not.toContain("attention");
    f.run(E.end());
    expect(attentionCalls(f.root)).toEqual([]);
  } finally { f.close(); }
});

test("With KATA_CODEX_CONTRACT off, the plugin supplies no contract and writes no attention whatever Kata's hook status says", () => {
  const f = planFixture("switch-off", false);
  try {
    writeFileSync(path.join(f.root, "hook-status"), hookStatus(false, false));
    f.env.KATA_REF = "demo#par1";
    const start = f.run(E.start());
    expect(contextOf(start.stdout)).not.toContain("Fake contract");
    expect(JSON.parse(start.stdout).systemMessage).toContain("Kata's contract hook is not set up for codex");
    f.run(E.end());
    expect(attentionCalls(f.root)).toEqual([]);
  } finally { f.close(); }
});

test("status finds the data folder Codex made for the plugin, or takes --data", () => {
  const f = statusFixture();
  try {
    const installed = path.join(f.home, "plugins", "data", "kata-codex-kata-plugin");
    mkdirSync(path.join(installed, "session"), { recursive: true });
    writeFileSync(path.join(installed, "session", "one.json"), "{}");
    writeFileSync(path.join(installed, "last-hook.json"), JSON.stringify({ event: "Stop", at: Date.now() }));
    const noEnv = { PLUGIN_DATA: "" };
    expect(f.status([], noEnv)).toContain(`${installed} (1 session files)`);
    expect(f.status([], noEnv)).toMatch(/^last hook +Stop /m);
    expect(f.status(["--data", f.data], noEnv)).toContain(`${f.data} (0 session files)`);
  } finally { f.close(); }
});

test("the lead is told once that update_plan is off, and a delegate or a second start is not", () => {
  const f = planFixture("notice-lead");
  try {
    const env = { ...f.env, CODEX_HOME: path.join(f.root, "no-codex") };
    const lead = { session_id: "notice-lead", cwd: f.root };
    const text = (event: Record<string, unknown>) => { const out = hook(f.root, env, { ...event, ...lead }).stdout; return out ? JSON.parse(out).hookSpecificOutput.additionalContext as string : ""; };
    expect(text(E.start())).toContain(`Kata: update_plan is not enabled in ${path.join(f.root, "no-codex", "config.toml")}; plans are not mirrored.`);
    expect(text(E.start())).not.toContain("update_plan is not enabled");
    expect(text(E.prompt())).not.toContain("update_plan is not enabled");
    f.start("notice-child", "/root/demo_ab12");
    expect(hook(f.root, env, { ...E.subStart({ agent_id: "notice-child2", transcript_path: "/nope" }), ...lead }).stdout).not.toContain("update_plan is not enabled");
  } finally { f.close(); }
});

test("status says Kata is not on PATH, with the variable that names it, instead of an exit status", () => {
  const f = statusFixture();
  try {
    const out = f.status([], { KATA_CODEX_EXECUTABLE: path.join(f.root, "absent") });
    expect(out).toMatch(/^kata +unknown — .*absent was not found\. Install Kata .*KATA_CODEX_EXECUTABLE/m);
    expect(out).toMatch(/^contract hook +unknown — .*was not found/m);
    expect(out).not.toContain("status null");
  } finally { f.close(); }
});

test("status prints the setting warnings and, with the contract on, the contract source", () => {
  const f = statusFixture();
  try {
    const out = f.status([], { KATA_INBOX_POLL_SECONDS: "soon", KATA_CODEX_CONTRACT: "on", KATA_CONTRACT_SOURCE: "~/absent.md", HOME: f.root });
    expect(out).toMatch(/^settings +.*KATA_INBOX_POLL_SECONDS="soon" is not a number/m);
    expect(out).toContain(`${path.join(f.root, "absent.md")} (KATA_CONTRACT_SOURCE) — not found, built-in used`);
    writeFileSync(path.join(f.root, "mine.md"), "x");
    expect(f.status([], { KATA_CODEX_CONTRACT: "on", KATA_CONTRACT_SOURCE: "~/mine.md", HOME: f.root })).not.toContain("not found");
  } finally { f.close(); }
});

test("the lead's rules say what an unmatched spawn name makes, as KATA_CODEX_DELEGATES has it", () => {
  const f = planFixture("wording-lead");
  try {
    const rules = (session_id: string, env: Record<string, string>) => contextOf(hook(f.root, { ...f.env, ...env }, { ...E.start(), session_id, cwd: f.root }).stdout);
    expect(rules("wording-on", {})).toContain("becomes a new plan item");
    const off = rules("wording-off", { KATA_CODEX_DELEGATES: "off" });
    expect(off).toContain("task_name");
    expect(off).not.toContain("new plan item");
  } finally { f.close(); }
});
