import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import path from "node:path";
import os from "node:os";
import { buildBundle, bundleFile } from "./antigravity-bundle";

const temp = mkdtempSync(path.join(os.tmpdir(), "kata-antigravity-bundle-"));
const output = path.join(temp, "hook.mjs");
try {
  buildBundle(output);
  const committed = readFileSync(bundleFile, "utf8");
  const generated = readFileSync(output, "utf8");
  if (committed !== generated) throw new Error(`plugins/antigravity/hook.mjs is stale; run bun run build:antigravity. It is built with the Bun version CI installs (scripts/antigravity-bundle.ts).`);
  console.log("Antigravity bundle matches hook.ts.");
} finally {
  rmSync(temp, { recursive: true, force: true });
}
