import { readFileSync } from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";

// The committed Antigravity bundle is checked byte for byte against a build by the Bun CI installs (BUN_VERSION in
// .github/actions/setup-kata/action.yml), and another Bun version can bundle differently. Both the build and the check
// therefore run that version, through `bun` itself when it already is that version and through `npx bun@<version>` otherwise.
const root = path.resolve(import.meta.dirname, "..");
export const pluginDir = path.join(root, "plugins/antigravity");
export const bundleFile = path.join(pluginDir, "hook.mjs");

const pinned = () => {
  const match = /BUN_VERSION:\s*"([^"]+)"/.exec(readFileSync(path.join(root, ".github/actions/setup-kata/action.yml"), "utf8"));
  if (!match) throw new Error("BUN_VERSION is not set in .github/actions/setup-kata/action.yml.");
  return match[1];
};

export function buildBundle(outfile: string): void {
  const version = pinned();
  const args = ["build", "hook.ts", "--target", "node", "--format", "esm", "--outfile", outfile];
  const options = { cwd: pluginDir, encoding: "utf8" as const };
  let result;
  if (Bun.version === version) result = spawnSync(process.execPath, args, options);
  // npx is a script on Windows, which only a shell runs; its arguments are quoted for it, paths with spaces included.
  else if (process.platform === "win32") result = spawnSync(["npx", "-y", `bun@${version}`, ...args].map(arg => `"${arg.replaceAll('"', '\\"')}"`).join(" "), { ...options, shell: true });
  else result = spawnSync("npx", ["-y", `bun@${version}`, ...args], options);
  if (result.status !== 0) throw new Error(result.stderr || result.error?.message || "bun build failed");
}

if (import.meta.main) {
  buildBundle(bundleFile);
  console.log(`Built ${path.relative(root, bundleFile)} with Bun ${pinned()}.`);
}
