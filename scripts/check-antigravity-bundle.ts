import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";

const root = path.resolve(import.meta.dirname, "..");
const temp = mkdtempSync(path.join(os.tmpdir(), "kata-antigravity-bundle-"));
const output = path.join(temp, "hook.mjs");
try {
  const result = spawnSync(process.execPath, ["build", "hook.ts", "--target", "node", "--format", "esm", "--outfile", output], {
    cwd: path.join(root, "plugins/antigravity"),
    encoding: "utf8",
  });
  if (result.status !== 0) throw new Error(result.stderr || "bun build failed");
  const committed = readFileSync(path.join(root, "plugins/antigravity/hook.mjs"), "utf8");
  const generated = readFileSync(output, "utf8");
  if (committed !== generated) throw new Error("plugins/antigravity/hook.mjs is stale; run bun run build:antigravity.");
  console.log("Antigravity bundle matches hook.ts.");
} finally {
  rmSync(temp, { recursive: true, force: true });
}
