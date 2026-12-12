import { describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";
import { switchValue } from "../../core/platform";
import { KATA_DESCRIPTION, KATA_SUBCOMMANDS } from "../../core/session-status";
import { defaultOf, settingsOf, varsOf } from "../../core/settings";

const root = path.join(import.meta.dir, "../..");
const hasPython = spawnSync("python3", ["--version"]).status === 0;
const python = (args: string[]) => spawnSync("python3", args, { cwd: root, encoding: "utf8", timeout: 60_000 });

// The shim's own tests (tests/hermes), run with the python3 on PATH so the suite, the gate and CI run them with no step of their own.
// A machine without python3 skips them.
describe.skipIf(!hasPython)("the Hermes Python shim", () => {
  test("its tests pass", () => {
    const run = python(["-m", "unittest", "discover", "-s", "tests/hermes", "-p", "test_*.py"]);
    if (run.status !== 0) console.error(run.stderr || run.error?.message);
    expect(run.status).toBe(0);
  }, 70_000);

  // What the shim must know before any process runs (Hermes reads plugin.yaml, registers the command and decides tracking before the sidecar starts) is
  // restated in Python; what it can learn from the sidecar's hello reply is not.
  test("what the shim restates of the core equals the core's", () => {
    const run = python(["tests/hermes/probe.py"]);
    expect(run.status, run.stderr).toBe(0);
    const shim = JSON.parse(run.stdout) as { description: string; argsHint: string; configKeys: string[]; off: Record<string, boolean>; offBooleans: Record<string, boolean> };
    expect(shim.description).toBe(KATA_DESCRIPTION);
    expect(shim.argsHint).toBe(KATA_SUBCOMMANDS.join(" | "));
    for (const [word, off] of Object.entries(shim.off)) expect([word, off]).toEqual([word, switchValue(word) === false]);
    expect(shim.offBooleans).toEqual({ false: true, true: false });

    const schema = (Bun.YAML.parse(readFileSync(path.join(root, "plugins/hermes/plugin.yaml"), "utf8")) as { config_schema: Record<string, { type: string; default?: unknown; description: string }> }).config_schema;
    const options = settingsOf("hermes").filter(setting => setting.hosts.hermes?.option);
    expect(shim.configKeys).toEqual(Object.keys(schema));
    expect(Object.keys(schema).sort()).toEqual(options.map(setting => setting.hosts.hermes!.option!).sort());
    for (const setting of options) {
      const entry = schema[setting.hosts.hermes!.option!]!;
      expect(entry.type).toBe(setting.kind === "switch" ? "bool" : "str");
      expect(entry.default).toBe(setting.kind === "switch" ? defaultOf(setting, "hermes") : undefined);
      for (const variable of varsOf(setting, "hermes")) expect(entry.description).toContain(variable);
    }
  });
});
