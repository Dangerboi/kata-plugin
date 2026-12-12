import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import path from "node:path";
import os from "node:os";
import { BUNDLES, buildBundle, bundleFile, type BundleName } from "./bundle";

const temp = mkdtempSync(path.join(os.tmpdir(), "kata-bundles-"));
try {
  for (const name of Object.keys(BUNDLES) as BundleName[]) {
    const { dir, out } = BUNDLES[name]!;
    const output = path.join(temp, `${name}-${out}`);
    buildBundle(name, output);
    if (readFileSync(bundleFile(name), "utf8") !== readFileSync(output, "utf8")) throw new Error(`${dir}/${out} is stale; run bun run build:bundles. It is built with the Bun version CI installs (scripts/bundle.ts).`);
  }
  console.log("Bundles match their sources.");
} finally {
  rmSync(temp, { recursive: true, force: true });
}
