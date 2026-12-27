import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { selectAffected } from "../support/affected";

const files: Record<string, string> = {
  "core/model.ts": "export const x = 1;",
  "core/engine.ts": 'import { x } from "./model";\nexport const y = x;',
  "plugins/host/index.ts": 'import { y } from "../../core/engine";\nexport default y;',
  "tests/fixture.ts": 'import host from "../plugins/host";\nexport default host;',
  "tests/host.test.ts": 'import fixture from "./fixture";\nfixture;',
  "tests/docs.test.ts": 'import { readFileSync } from "node:fs";\nreadFileSync("docs/how-to/install.md");',
  "tests/plain.test.ts": 'import { expect } from "bun:test";\nexpect(1).toBe(1);',
  "docs/how-to/install.md": "# Install",
  "docs/other.md": "# Other",
};
const read = (file: string) => files[file];
const candidates = Object.keys(files).filter(file => file.endsWith(".test.ts"));

describe("selectAffected", () => {
  test("a core file selects the tests that import it through other modules", () => {
    expect(selectAffected(["core/model.ts"], candidates, read)).toEqual({ selected: ["tests/host.test.ts"] });
  });

  test("a Markdown file a test names by path selects that test only", () => {
    expect(selectAffected(["docs/how-to/install.md"], candidates, read)).toEqual({ selected: ["tests/docs.test.ts"] });
    expect(selectAffected(["docs/other.md"], candidates, read)).toEqual({ selected: [] });
  });

  test("a non-code file a test names only by its file name still selects it", () => {
    expect(selectAffected(["somewhere/else/install.md"], candidates, read)).toEqual({ selected: ["tests/docs.test.ts"] });
  });

  test("a deleted module selects the tests that import it by specifier", () => {
    expect(selectAffected(["core/gone.ts"], [...candidates, "tests/late.test.ts"], file => file === "tests/late.test.ts" ? 'import "../core/gone";' : files[file]))
      .toEqual({ selected: ["tests/late.test.ts"] });
  });

  test("a module a test names by a relative path string, not an import, selects it through that module's imports", () => {
    const tree: Record<string, string> = {
      "core/b.ts": "export const b = 1;",
      "core/a.ts": 'import { b } from "./b";\nexport const a = b;',
      "tests/bundle.test.ts": 'await Bun.build({ entrypoints: [path.join(import.meta.dir, "../core/a.ts")] });',
      "tests/other.test.ts": 'import "bun:test";',
    };
    expect(selectAffected(["core/b.ts"], ["tests/bundle.test.ts", "tests/other.test.ts"], file => tree[file])).toEqual({ selected: ["tests/bundle.test.ts"] });
  });

  test("a relative path string written from the repo root, not the test's folder, is followed", () => {
    const tree: Record<string, string> = {
      "core/b.ts": "export const b = 1;",
      "core/a.ts": 'import { b } from "./b";\nexport const a = b;',
      "tests/x.test.ts": 'await Bun.build({ entrypoints: ["./core/a.ts"] });',
    };
    expect(selectAffected(["core/b.ts"], ["tests/x.test.ts"], file => tree[file])).toEqual({ selected: ["tests/x.test.ts"] });
  });

  test("a changed test file selects itself", () => {
    expect(selectAffected(["tests/plain.test.ts"], candidates, read)).toEqual({ selected: ["tests/plain.test.ts"] });
  });

  test("files the runner and CI depend on run everything", () => {
    for (const file of ["tests/run.ts", "package.json", "bun.lock", "bunfig.toml", "tsconfig.json", ".github/workflows/compatibility.yml", "scripts/vendor-core.ts", "core/kata-cli.ts", "tests/timings.json"]) {
      expect(selectAffected([file, "docs/other.md"], candidates, read)).toEqual({ all: `${file} changed` });
    }
  });

  test("a file the runner imports, however deep, runs everything", () => {
    const runner: Record<string, string> = { ...files, "tests/run.ts": 'import "../scripts/env";', "scripts/env.ts": 'import "../core/registry";', "core/registry.ts": "export const r = 1;" };
    for (const file of ["scripts/env.ts", "core/registry.ts"]) {
      expect(selectAffected([file], candidates, name => runner[name])).toEqual({ all: `${file} changed` });
    }
  });

  test("a test that lists a folder is selected for any change", () => {
    const scan: Record<string, string> = { ...files, "tests/scan.test.ts": 'import { readdirSync } from "node:fs";\nreaddirSync("core");' };
    expect(selectAffected(["docs/other.md"], Object.keys(scan).filter(file => file.endsWith(".test.ts")), file => scan[file]))
      .toEqual({ selected: ["tests/scan.test.ts"] });
  });

  test("a change to the selector itself runs everything", () => {
    const runner: Record<string, string> = { ...files, "tests/run.ts": 'import "./support/affected";', "tests/support/affected.ts": "export {};" };
    expect(selectAffected(["tests/support/affected.ts"], candidates, name => runner[name])).toEqual({ all: "tests/support/affected.ts changed" });
  });

  test("a change in a plugin's folder selects the tests of the folder of the same name", () => {
    const tree: Record<string, string> = { "plugins/hermes/client.py": "", "tests/hermes/py.test.ts": 'import "bun:test";', "tests/pi/other.test.ts": 'import "bun:test";' };
    expect(selectAffected(["plugins/hermes/client.py"], ["tests/hermes/py.test.ts", "tests/pi/other.test.ts"], file => tree[file])).toEqual({ selected: ["tests/hermes/py.test.ts"] });
  });

  test("a Python test under tests/<host>/ selects the tests of that folder", () => {
    const tree: Record<string, string> = { "tests/hermes/test_client.py": "", "tests/hermes/py.test.ts": 'import "bun:test";', "tests/pi/other.test.ts": 'import "bun:test";' };
    expect(selectAffected(["tests/hermes/test_client.py"], ["tests/hermes/py.test.ts", "tests/pi/other.test.ts"], file => tree[file])).toEqual({ selected: ["tests/hermes/py.test.ts"] });
  });

  test("a Codex fixture or schema selects the Codex test that reads it", () => {
    const real = (file: string) => existsSync(file) ? readFileSync(file, "utf8") : undefined;
    for (const file of ["tests/codex/fixtures/0.174.0/stop.json", "tests/codex/fixtures/0.174.0/child-rollout.jsonl", "tests/codex/fixtures/schema/stop.command.output.schema.json", "tests/codex/fixtures/0.174.0/post-tool-use-mcp-kata-create.json"]) {
      expect(selectAffected([file], ["tests/codex/codex-mcp.test.ts", "tests/plain.test.ts"], file => file === "tests/plain.test.ts" ? files[file] : real(file))).toEqual({ selected: ["tests/codex/codex-mcp.test.ts"] });
    }
  });
});
