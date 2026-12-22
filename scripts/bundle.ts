/// <reference types="bun" />
import { readFileSync } from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { PLUGINS } from "./plugins.ts";
import type { HostId } from "../core/settings.ts";

// The committed bundles are checked byte for byte against a build by the Bun CI installs (BUN_VERSION in
// .github/actions/setup-kata/action.yml), and another Bun version can bundle differently. Both the build and the check
// therefore run that version, through `bun` itself when it already is that version and through `npx bun@<version>` otherwise.
const root = path.resolve(import.meta.dirname, "..");
// Each plugin that ships one bundled file (scripts/plugins.ts): its folder, the entry in it and the bundle it commits.
export const BUNDLES = Object.fromEntries(Object.entries(PLUGINS).flatMap(([host, plugin]) => plugin.bundle ? [[host, { dir: `plugins/${plugin.folder}`, ...plugin.bundle }]] : [])) as Partial<Record<HostId | "infinitary", { dir: string; entry: string; out: string }>>;
BUNDLES.infinitary = { dir: "plugins/infinitary", entry: "src/main.ts", out: "mirror.mjs" };
export type BundleName = keyof typeof BUNDLES;
export const bundleFile = (name: BundleName) => path.join(root, BUNDLES[name]!.dir, BUNDLES[name]!.out);

export const pinned = () => {
  const match = /BUN_VERSION:\s*"([^"]+)"/.exec(readFileSync(path.join(root, ".github/actions/setup-kata/action.yml"), "utf8"));
  if (!match) throw new Error("BUN_VERSION is not set in .github/actions/setup-kata/action.yml.");
  return match[1];
};

export function buildBundle(name: BundleName, outfile: string): void {
  const version = pinned();
  const args = ["build", BUNDLES[name]!.entry, "--target", "node", "--format", "esm", "--outfile", outfile];
  const options = { cwd: path.join(root, BUNDLES[name]!.dir), encoding: "utf8" as const };
  let result;
  if (Bun.version === version) result = spawnSync(process.execPath, args, options);
  // npx is a script on Windows, which only a shell runs; its arguments are quoted for it, paths with spaces included.
  else if (process.platform === "win32") result = spawnSync(["npx", "-y", `bun@${version}`, ...args].map(arg => `"${arg.replaceAll('"', '\\"')}"`).join(" "), { ...options, shell: true });
  else result = spawnSync("npx", ["-y", `bun@${version}`, ...args], options);
  if (result.status !== 0) throw new Error(result.stderr || result.error?.message || "bun build failed");
}

if (import.meta.main) {
  for (const name of Object.keys(BUNDLES) as BundleName[]) {
    buildBundle(name, bundleFile(name));
    console.log(`Built ${path.relative(root, bundleFile(name))} with Bun ${pinned()}.`);
  }
}
