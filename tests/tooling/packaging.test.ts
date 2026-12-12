import { createRequire } from "node:module";
import { expect, test } from "bun:test";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { HOSTS } from "../../core/settings";
import { HERMES_VERSION } from "../../scripts/hermes-version";
import { PLUGINS } from "../../scripts/plugins";
const root = path.resolve(import.meta.dir, "../..");
const json = (name: string) => JSON.parse(readFileSync(path.join(root, name), "utf8"));
// npm's trusted publisher names this one workflow file for every package. Its jobs, by name:
const flow = readFileSync(path.join(root, ".github/workflows/publish-pi.yml"), "utf8");
const publishJobs = Object.fromEntries(flow.split(/^jobs:\n/m)[1].split(/^(?=  [\w-]+:\n)/m).map(job => [job.match(/^  ([\w-]+):/)![1], job]));
const packages: { prefix: string; dir: string }[] = JSON.parse(flow.match(/PACKAGES: '(.+)'/)![1]);

test("host manifests expose only the intended host and declare pi's supplied peers", () => {
  const omp = json("plugins/oh-my-pi/package.json");
  expect(omp.pi).toBeUndefined();
  expect(omp.omp.extensions).toEqual(["./src/kata.ts"]);
  expect(json("package.json").pi.extensions).toEqual(["./plugins/pi/src/kata.ts"]);
  const pi = json("plugins/pi/package.json");
  expect(pi.pi.extensions).toEqual(["./src/kata.ts"]);
  expect(json("package.json").keywords).toContain("pi-package");
  expect(pi.keywords).toContain("pi-package");
  // pi supplies these at run time; bundling them would load a second copy.
  expect(pi.peerDependencies).toMatchObject({ "@earendil-works/pi-coding-agent": ">=1.2.0", typebox: "*" });
  expect(pi.dependencies).toBeUndefined();
});

test("the OpenCode manifest resolves a local folder and an npm install to the plugin entry", () => {
  const dir = path.join(root, "plugins", "opencode");
  const manifest = json("plugins/opencode/package.json");
  expect(manifest.name).toBe("@dangerboi/kata-opencode");
  expect(manifest.type).toBe("module");
  // OpenCode resolves `<name>/server`, then `<name>`, through exports; a folder with a package name and exports resolves the same way.
  expect(manifest.exports["."]).toBe("./src/kata.ts");
  expect(manifest.exports["./server"]).toBeUndefined();
  expect(Bun.resolveSync(manifest.name, dir)).toBe(path.join(dir, "src", "kata.ts"));
  // The TUI part: OpenCode finds it through `exports["./tui"]` and never falls back to the root entry for it.
  expect(manifest.exports["./tui"]).toBe("./src/tui.ts");
  expect(Bun.resolveSync(`${manifest.name}/tui`, dir)).toBe(path.join(dir, "src", "tui.ts"));
  expect(manifest.publishConfig.access).toBe("public");
  expect(manifest.dependencies).toBeUndefined();
  // The host types are the repo's own typecheck input; the package never depends on them.
  expect(manifest.peerDependencies).toBeUndefined();
  // Trusted publishing names publish-pi.yml, so every package publishes from a job in that file.
  expect(existsSync(path.join(root, ".github/workflows/publish-opencode.yml"))).toBe(false);
  expect(Object.keys(publishJobs)).toEqual(["verify", "publish", "release"]);
  // The job with publish rights runs pinned actions, and only after the verify job.
  expect(publishJobs.publish).toContain("needs: verify");
  expect([...flow.matchAll(/uses: (\S+)/g)].map(match => match[1]).filter(use => !use.startsWith("./") && !/@[0-9a-f]{40}$/.test(use))).toEqual([]);
  expect(packages).toContainEqual({ prefix: "opencode", dir: "opencode" });
  expect(flow).toMatch(/^permissions: \{\}$/m);
  expect(publishJobs.publish).toContain("id-token: write");
  expect(publishJobs.verify).not.toContain("id-token");
  expect(publishJobs.release).not.toContain("id-token");
  expect(publishJobs.publish).toContain("E404");
});

test("the Codex manifest exposes its hook bundle and shared marketplace entry", () => {
  const manifest = json("plugins/codex/.codex-plugin/plugin.json");
  expect(manifest).toMatchObject({ name: "kata-codex", hooks: "./hooks/hooks.json" });
  const marketplace = json(".claude-plugin/marketplace.json");
  expect(marketplace.plugins).toEqual(expect.arrayContaining([expect.objectContaining({ name: manifest.name, source: "./plugins/codex", version: manifest.version })]));
});

test("every Codex hook command goes through the launcher that finds Bun", () => {
  const hooks = json("plugins/codex/hooks/hooks.json").hooks as Record<string, { matcher?: string; hooks: { type: string; command: string }[] }[]>;
  const commands = Object.values(hooks).flatMap(groups => groups.flatMap(group => group.hooks.map(hook => hook.command)));
  expect(commands.length).toBeGreaterThan(0);
  for (const command of commands) expect(command).toBe('sh "$PLUGIN_ROOT/src/run.sh" hook');
});

test("the omp package is listed as an omp plugin and publishes from the shared workflow", () => {
  const manifest = json("plugins/oh-my-pi/package.json");
  // omp keys installed plugins by package name; the marketplace and npm installs share it, so they cannot load twice.
  expect(manifest.name).toBe("@dangerboi/kata-omp");
  // omppackages.com lists npm packages carrying one of its omp keywords.
  expect(manifest.keywords).toContain("omp-plugin");
  expect(manifest.publishConfig.access).toBe("public");
  expect(manifest.dependencies).toBeUndefined();
  expect(packages).toContainEqual({ prefix: "omp", dir: "oh-my-pi" });
});

test("the plugin table lists exactly the core's hosts, each with a folder, a manifest and a docs page", () => {
  expect(Object.keys(PLUGINS).sort()).toEqual([...HOSTS].sort());
  for (const { folder, manifest } of Object.values(PLUGINS)) {
    expect(existsSync(path.join(root, "plugins", folder, manifest)), `${folder}/${manifest}`).toBe(true);
    expect(existsSync(path.join(root, "docs/reference", `${folder}.md`)), `docs/reference/${folder}.md`).toBe(true);
  }
  // The publish workflow lists its packages itself (a tag dispatched by hand runs the workflow from main against an older tree), so the table is what it is checked against.
  const byPrefix = (list: { prefix?: string }[]) => [...list].sort((a, b) => a.prefix!.localeCompare(b.prefix!));
  expect(byPrefix(packages)).toEqual(byPrefix(Object.values(PLUGINS).filter(plugin => plugin.npm).map(plugin => ({ prefix: plugin.npm, dir: plugin.folder }))));
});

test("each plugin's newest changelog release is the version its manifest ships", () => {
  for (const { folder, manifest } of Object.values(PLUGINS)) {
    // pi's package changelog parser: a "## " heading that starts with a version, else the section is skipped.
    const versions = readFileSync(path.join(root, "plugins", folder, "CHANGELOG.md"), "utf8").split("\n")
      .filter(line => line.startsWith("## ")).map(line => line.match(/##\s+\[?(\d+\.\d+\.\d+)\]?/)?.[1]).filter(Boolean);
    if (versions.length) expect({ plugin: folder, version: versions[0] }).toEqual({ plugin: folder, version: json(`plugins/${folder}/${manifest}`).version });
  }
  // `pi install git:…` installs the root manifest, so it carries pi's version.
  expect(json("package.json").version).toBe(json("plugins/pi/package.json").version);
});

test("the version `/kata status` reports is the one the build wrote from each plugin's manifest", () => {
  for (const { folder, manifest } of Object.values(PLUGINS)) {
    const written = readFileSync(path.join(root, "plugins", folder, "core/version.ts"), "utf8");
    expect(written.startsWith("// Generated from core/"), folder).toBe(true);
    expect({ plugin: folder, version: written.match(/^export const PLUGIN_VERSION = "([^"]+)";$/m)?.[1] }).toEqual({ plugin: folder, version: json(`plugins/${folder}/${manifest}`).version });
  }
});

test("the Antigravity release manifests and hook commands stay aligned", () => {
  const packageManifest = json("plugins/antigravity/package.json");
  const pluginManifest = json("plugins/antigravity/.antigravity-plugin/plugin.json");
  expect(pluginManifest).toMatchObject({ name: "kata-antigravity", version: packageManifest.version });
  // Each event's hooks.json entry, as agy reads it: the matcher group, its hook list and the command. An event without a matcher lists the command directly.
  const command = { type: "command", command: "node ./hook.mjs" };
  expect(json("plugins/antigravity/hooks.json")).toEqual({
    SessionStart: { SessionStart: [{ command: command.command }] },
    PreInvocation: { PreInvocation: [{ command: command.command }] },
    PreToolUse: { PreToolUse: [{ matcher: "write_file|edit_file|run_command|invoke_subagent", hooks: [command] }] },
    PostToolUse: { PostToolUse: [{ matcher: "write_file|edit_file|run_command|invoke_subagent|send_message", hooks: [command] }] },
    Stop: { Stop: [{ command: command.command }] },
  });
});

test("the Hermes plugin's manifest, version and hooks stay aligned", () => {
  const dir = path.join(root, "plugins/hermes");
  const manifest = readFileSync(path.join(dir, "plugin.yaml"), "utf8");
  expect(manifest.match(/^version: "([^"]+)"$/m)?.[1]).toBe(json("plugins/hermes/package.json").version);
  expect(existsSync(path.join(dir, "sidecar.mjs"))).toBe(true);
  const registered = [...readFileSync(path.join(dir, "__init__.py"), "utf8").matchAll(/ctx\.register_hook\("([a-z_]+)"/g)].map(match => match[1]).sort();
  const provided = [...(manifest.match(/^provides_hooks:\n((?:\s+- .+\n)+)/m)?.[1] ?? "").matchAll(/- (\S+)/g)].map(match => match[1]).sort();
  expect(registered).toEqual(provided);
});

// The paths `npm pack --dry-run` would publish from a plugin folder; the dry run still runs prepack and postpack.
function packedFiles(dir: string): string[] {
  const run = Bun.spawnSync(["npm", "pack", "--dry-run", "--json"], { cwd: dir, stderr: "pipe" });
  expect(run.exitCode).toBe(0);
  const out = run.stdout.toString();
  // npm 11 prints an array of packs, npm 12 an object keyed by package name.
  const packed = JSON.parse(out.slice(out.search(/^[[{]/m)));
  return (Array.isArray(packed) ? packed[0] : Object.values<{ files: { path: string }[] }>(packed)[0]).files.map((f: { path: string }) => f.path);
}

for (const plugin of ["pi", "oh-my-pi", "opencode"]) {
  test(`the ${plugin} npm tarball carries the license, changelog and every module, and leaves the folder clean`, () => {
    const dir = path.join(root, "plugins", plugin);
    const files = packedFiles(dir);
    expect(files).toEqual(expect.arrayContaining(["LICENSE", "CHANGELOG.md", "README.md", "package.json"]));
    // Every module the entry reaches ships: the tarball holds each .ts file of the plugin's src and core folders.
    for (const sub of ["src", "core"]) for (const file of readdirSync(path.join(dir, sub)).filter(name => name.endsWith(".ts"))) expect(files).toContain(`${sub}/${file}`);
    expect(existsSync(path.join(dir, "LICENSE"))).toBe(false);
  });
}

test("the dsh npm tarball carries the built entry, its bundle layer and the license, no source, and leaves the checkout's build alone", () => {
  // prepack builds lib/kata.js, and a profile may link this checkout: pack a copy so the suite never swaps the build a running dsh loads.
  const source = path.join(root, "plugins", "dsh");
  const built = path.join(source, "lib", "kata.js");
  const before = existsSync(built) ? statSync(built).mtimeMs : undefined;
  const copy = mkdtempSync(path.join(process.env.KATA_TEST_ROOT!, "dsh-pack-"));
  const dir = path.join(copy, "plugins", "dsh");
  const lib = path.join(source, "lib");
  cpSync(source, dir, { recursive: true, filter: file => file !== lib && !file.startsWith(lib + path.sep) });
  cpSync(path.join(root, "LICENSE"), path.join(copy, "LICENSE"));
  expect(packedFiles(dir).sort()).toEqual(["CHANGELOG.md", "LICENSE", "README.md", "cordis.patch.yml", "lib/kata.js", "package.json"]);
  expect(existsSync(path.join(dir, "LICENSE"))).toBe(false);
  expect(existsSync(built) ? statSync(built).mtimeMs : undefined).toBe(before);
  // The package declares no dependencies, so the bundle may import Node's built-ins only: anything else fails to load after an npm install.
  const imports = [...readFileSync(path.join(dir, "lib/kata.js"), "utf8").matchAll(/^import\b[^;]*?\bfrom\s*"([^"]+)"|^import\s*"([^"]+)"/gm)].map(match => match[1] ?? match[2]);
  expect(imports.length).toBeGreaterThan(0);
  expect(imports.filter(specifier => !specifier.startsWith("node:"))).toEqual([]);
});

test("every package's tag starts the publish workflow; the verify job packs it, and the job holding the id-token runs no repository code", () => {
  const tags = JSON.parse(flow.match(/^ {4}tags: (\[.*\])$/m)![1]);
  for (const { prefix } of packages) expect(tags).toContain(`${prefix}-v*`);
  // prepack builds kata-dsh with Bun; `kata-version: none` keeps Kata out of the verify job, which packs the tarball.
  const bun = /uses: \.\/\.github\/actions\/setup-kata\n\s+with:\n\s+kata-version: none\n/;
  // Only a tree with plugins/dsh installs Bun: some tags from before it carry copies of the action that refuse `kata-version: none`.
  expect(publishJobs.verify).toMatch(new RegExp(`if: hashFiles\\('plugins/dsh/package\\.json'\\) != ''\\n\\s+${bun.source}`));
  expect(publishJobs.verify).toContain("npm pack --pack-destination");
  expect(publishJobs.verify).toContain("actions/upload-artifact@");
  // The publish job checks out nothing, runs no action of the repository's and no package script: it publishes the packed tarball.
  expect(publishJobs.publish).not.toContain("actions/checkout@");
  expect(publishJobs.publish).not.toContain("uses: ./");
  expect(publishJobs.publish).toContain("actions/download-artifact@");
  expect(publishJobs.publish).toContain('npm publish "$RUNNER_TEMP/packs/$PREFIX.tgz" --tag "$NPM_TAG" --ignore-scripts');
});

// The dispatched run takes PACKAGES from main but checks out the tag, which can predate a package's folder.
function packOldTree(tag: string) {
  const loop = flow.split("\n").find(line => line.trimStart().startsWith("for p in "))!.trim();
  const tree = mkdtempSync(path.join(process.env.KATA_TEST_ROOT!, "old-tag-"));
  mkdirSync(path.join(tree, "plugins", "pi"), { recursive: true });
  writeFileSync(path.join(tree, "plugins", "pi", "package.json"), "{}");
  const bin = path.join(tree, "bin");
  mkdirSync(bin);
  writeFileSync(path.join(bin, "npm"), `#!/bin/sh\npwd >> "${tree}/packed"\n`, { mode: 0o755 });
  const run = Bun.spawnSync(["bash", "-e", "-c", loop], { cwd: tree, stdout: "pipe", stderr: "pipe", env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, PACKAGES: JSON.stringify(packages), TAG: tag } });
  const packed = existsSync(path.join(tree, "packed")) ? readFileSync(path.join(tree, "packed"), "utf8").trim().split("\n").map(dir => path.relative(tree, dir)) : [];
  return { exitCode: run.exitCode, output: run.stdout.toString() + run.stderr.toString(), packed };
}

test("a tag dispatched by hand packs only the packages its tree has", () => {
  const run = packOldTree("pi-v1.0.0");
  expect(run.exitCode, run.output).toBe(0);
  expect(run.packed).toEqual([path.join("plugins", "pi")]);
});

test("a tag whose own package folder is missing fails verify", () => {
  const run = packOldTree("omp-v1.0.0");
  expect(run.exitCode).not.toBe(0);
  expect(run.output).toContain("omp-v1.0.0 names plugins/oh-my-pi, which its tree lacks.");
});

test("the dsh package publishes from the shared workflow, loads its built entry and ships its bundle layer", () => {
  const manifest = json("plugins/dsh/package.json");
  expect(manifest.name).toBe("@dangerboi/kata-dsh");
  expect(manifest.type).toBe("module");
  // `dsh plugin add @dangerboi/kata-dsh` installs it from npm; `dsh plugin add <folder>` links a checkout.
  expect(manifest.private).toBeUndefined();
  expect(manifest.publishConfig.access).toBe("public");
  expect(packages).toContainEqual({ prefix: "dsh", dir: "dsh" });
  // Packing builds the entry in prepack, so a tarball never carries a stale or missing lib/kata.js.
  expect(manifest.scripts.prepack).toStartWith("bun run build && ");
  expect(manifest.scripts.build).toContain("--outfile=lib/kata.js");
  // dsh imports a plugin under Node, which cannot load the TypeScript source from node_modules: the entry is the built file.
  expect(manifest.main).toBe("./lib/kata.js");
  expect(manifest.exports["."]).toBe("./lib/kata.js");
  expect(manifest.dsh.bundle.patch).toBe("./cordis.patch.yml");
  // dsh's plugin manager (`evaluatePluginCompatibility` in @deepseek-ai/dsh-app-boot) refuses a plugin whose range excludes the running dsh,
  // at `dsh plugin add` and when the profile boots, prereleases included. The floor is the first dsh the plugin was tested on. The cap stays
  // below every 0.3.0 release (`<0.3.0-0`: a plain `<0.3.0` admits 0.3.0's alphas) because dsh is alpha and a new minor may break the plugin API: each new dsh minor is retested, and the range widens in
  // the same change (docs/development.md, Releases). A floor with no cap would let dsh run a plugin nobody tested against it.
  expect(manifest.engines.dsh).toBe(">=0.2.3-alpha.3 <0.3.0-0");
  // dsh counts prereleases in the range (`includePrerelease`): the same check, with dsh's own semver, on the versions that matter.
  const semver = createRequire(import.meta.url)("semver") as { satisfies(version: string, range: string, options: { includePrerelease: boolean }): boolean };
  const admits = (version: string) => semver.satisfies(version, manifest.engines.dsh, { includePrerelease: true });
  expect(admits("0.2.3-alpha.4")).toBe(true);
  expect(admits("0.2.9")).toBe(true);
  expect(admits("0.2.3-alpha.2")).toBe(false);
  expect(admits("0.2.2-rc.5")).toBe(false);
  expect(admits("0.3.0-alpha.1")).toBe(false);
  expect(admits("0.3.0")).toBe(false);
  expect(readFileSync(path.join(root, "plugins", "dsh", "cordis.patch.yml"), "utf8")).toContain(`name: '${manifest.name}'`);
  expect(manifest.dependencies).toBeUndefined();
});

test("the dsh packages the adapter is typechecked against are pinned exactly at the tested dsh", () => {
  const dev: Record<string, string> = json("package.json").devDependencies;
  const dsh = Object.entries(dev).filter(([name]) => name.startsWith("@deepseek-ai/dsh-"));
  expect(dsh.length).toBeGreaterThan(0);
  // The `latest` tag of these packages lags the alpha releases, so a range or a tag would typecheck against a dsh nobody ran.
  const tested = /\| dsh \| [^|]+\| ([^ |]+) \|/.exec(readFileSync(path.join(root, "docs/how-to/install.md"), "utf8"))?.[1];
  expect(tested).toBeDefined();
  for (const [name, version] of Object.entries(dev).filter(([name]) => name.startsWith("@deepseek-ai/"))) {
    expect(version, name).toMatch(/^\d+\.\d+\.\d+(-[\w.]+)?$/);
    if (name.startsWith("@deepseek-ai/dsh-")) expect(version, name).toBe(tested!);
  }
});

test("the OpenCode types the adapter is typechecked against are pinned at the minimum OpenCode and imported as types only", () => {
  const minimum = /\| OpenCode \| ([^ |]+) \|/.exec(readFileSync(path.join(root, "docs/how-to/install.md"), "utf8"))?.[1];
  expect(minimum).toBeDefined();
  expect(json("package.json").devDependencies["@opencode/plugin"]).toBe(minimum);
  const dir = path.join(root, "plugins", "opencode");
  // The minimum the adapter itself checks the host against is the same one.
  expect(/const OPENCODE_MINIMUM = "([^"]+)"/.exec(readFileSync(path.join(dir, "src", "kata.ts"), "utf8"))?.[1]).toBe(minimum);
  for (const file of readdirSync(path.join(dir, "src")).filter(name => name.endsWith(".ts"))) {
    const source = readFileSync(path.join(dir, "src", file), "utf8");
    // Any way to load `@opencode/*` at run time: a value import or re-export, a bare import, a dynamic import or a require.
    expect(source.match(/^\s*(?:import|export)\s+(?!type\b)[^;]*?from\s+["']@opencode\/.*$/gm) ?? [], file).toEqual([]);
    expect(source.match(/^\s*import\s+["']@opencode\/.*$/gm) ?? [], file).toEqual([]);
    expect(source.match(/(?:\bimport|\brequire)\s*\(\s*["']@opencode\//g) ?? [], file).toEqual([]);
  }
});

test("each distributable keeps its complete local import graph inside its folder", () => {
  for (const plugin of ["oh-my-pi", "pi", "opencode", "dsh"]) {
    const dir = path.join(root, "plugins", plugin);
    const visited = new Set<string>();
    const visit = (file: string) => {
      expect(file.startsWith(dir + path.sep)).toBe(true);
      if (visited.has(file)) return;
      visited.add(file);
      const source = readFileSync(file, "utf8");
      for (const match of source.matchAll(/(?:from\s*|import\s*\()\s*["'](\.[^"']+)["']/g)) {
        visit(path.resolve(path.dirname(file), match[1] + (path.extname(match[1]) ? "" : ".ts")));
      }
    };
    visit(path.join(dir, "src", "kata.ts"));
    expect(visited.has(path.join(dir, "core", "kata-core.ts"))).toBe(true);
    if (plugin === "opencode") visit(path.join(dir, "src", "tui.ts"));
  }
});

test("a tag publishes only from main, and its release notes are its changelog section", () => {
  expect(publishJobs.verify).toContain("fetch-depth: 0");
  expect(publishJobs.verify).toContain("git merge-base --is-ancestor HEAD origin/main");
  expect(publishJobs.release).toContain("needs: [verify, publish]");
  expect(publishJobs.release).toContain("contents: write");
  expect(publishJobs.publish + publishJobs.verify).not.toContain("contents: write");
  const cut = (version: string, text: string) => Bun.spawnSync(["awk", "-v", `v=${version}`, "-f", "scripts/changelog-section.awk"], { cwd: root, stdin: Buffer.from(text) }).stdout.toString();
  const log = "# Changelog\n\n## [Unreleased]\n\n- x\n\n## [1.1.0] - 2026-01-02\n\n### Added\n- b\n\n## [1.0.0] - 2026-01-01\n- a\n\n[Unreleased]: https://e/1\n[1.0.0]: https://e/2\n";
  expect(cut("1.1.0", log)).toBe("\n### Added\n- b\n\n");
  expect(cut("1.0.0", log)).toBe("- a\n\n");
  expect(cut("9.9.9", log)).toBe("");
  for (const { dir } of packages) expect(cut(json(`plugins/${dir}/package.json`).version, readFileSync(path.join(root, "plugins", dir, "CHANGELOG.md"), "utf8")).trim()).not.toBe("");
  // The draft's title is the package name without its scope, like every earlier release (kata-omp 5.7.0).
  const naming = publishJobs.release.match(/^\s+(node -e .* >> "\$GITHUB_OUTPUT")$/m)![1];
  for (const { dir } of packages) {
    const output = path.join(mkdtempSync(path.join(os.tmpdir(), "release-name-")), "output");
    Bun.spawnSync(["bash", "-c", naming], { cwd: root, env: { ...process.env, DIR: dir, GITHUB_OUTPUT: output } });
    const { name, version } = json(`plugins/${dir}/package.json`);
    expect(readFileSync(output, "utf8")).toBe(`version=${version}\ntitle=${name.replace("@dangerboi/", "")} ${version}\n`);
  }
  expect(publishJobs.release).toContain("title: ${{ steps.name.outputs.title }}");
});

test("the omp marketplace lists the plugin folders, and the install id the docs and the smoke use is built from it", () => {
  const read = (file: string) => readFileSync(path.join(root, file), "utf8");
  const marketplace = json(".omp-plugin/marketplace.json");
  const names = marketplace.plugins.map((plugin: any) => plugin.name);
  expect(new Set(names).size).toBe(names.length);
  expect(Object.fromEntries(marketplace.plugins.map((plugin: any) => [plugin.name, plugin.source]))).toEqual({ kata: "./plugins/oh-my-pi", "kata-pi": "./plugins/pi" });
  for (const plugin of marketplace.plugins) expect(existsSync(path.join(root, plugin.source, "package.json")), plugin.name).toBe(true);
  const entry = marketplace.plugins.find((plugin: any) => plugin.source === "./plugins/oh-my-pi");
  const id = `${entry.name}@${marketplace.name}`;
  const install = read("docs/how-to/install.md");
  expect(install).toContain(`omp plugin install ${id}`);
  expect(install).toContain(`omp plugin upgrade ${id}`);
  expect(install).toContain(`identifies the plugin as \`${id}\``);
  expect(read("docs/reference/oh-my-pi.md")).toContain(`Plugin ID: \`${id}\``);
  expect(read("scripts/smoke-omp-scenarios.ts")).toContain(`const MARKETPLACE_ID = "${id}";`);
});

test("the Claude Code versions CI pins are the minimum and tested versions the docs and the type header name", () => {
  const read = (file: string) => readFileSync(path.join(root, file), "utf8");
  const pinned = JSON.parse(read(".github/workflows/claude-code.yml").match(/^\s+claude: (\[.*\])$/m)![1]);
  const row = /\| Claude Code \| (\d+\.\d+\.\d+) \| (\d+\.\d+\.\d+) \|/.exec(read("docs/how-to/install.md"))!;
  expect(pinned).toEqual([row[1], row[2]]);
  expect(read(".github/workflows/release-claude-code.yml")).toContain(`CLAUDE_CODE_VERSION: "${row[2]}"`);
  expect(read("plugins/claude-code/README.md")).toContain(`Claude Code ${row[2]}, the tested version (${row[1]} is the minimum)`);
  expect(read("plugins/claude-code/types/claude-code.d.ts")).toContain(`declared by Claude Code ${row[2]}.`);
  // Strict only on the marketplace: on the plugin it reports the vendored core's TypeScript warnings.
  expect(json("package.json").scripts["validate:claude"].match(/--strict/g)).toHaveLength(1);
});

test("the Claude marketplace installs kata-cc from the release branch the release workflow moves", () => {
  const marketplace = json(".claude-plugin/marketplace.json");
  const manifest = json("plugins/claude-code/.claude-plugin/plugin.json");
  const listed = marketplace.plugins.find((plugin: any) => plugin.name === manifest.name);
  // A folder path would install main, unreleased changes included; Claude Code and Codex both read git-subdir.
  expect(listed).toMatchObject({ name: manifest.name, version: manifest.version, source: { source: "git-subdir", url: "Dangerboi/kata-plugin", path: "plugins/claude-code", ref: "release/claude-code" } });
  expect(existsSync(path.join(root, listed.source.path, ".claude-plugin/plugin.json"))).toBe(true);
  expect(manifest.homepage).toMatch(/^https:\/\//);
  expect(manifest.repository).toMatch(/^https:\/\//);
  expect(manifest.keywords.length).toBeGreaterThan(0);
  expect(listed.homepage).toBe(manifest.homepage);
  expect(listed.repository).toBe(manifest.repository);
  expect(listed.keywords).toEqual(manifest.keywords);
  const release = readFileSync(path.join(root, ".github/workflows/release-claude-code.yml"), "utf8");
  expect(release).toContain(`BRANCH: ${listed.source.ref}`);
  expect([...release.matchAll(/uses: (\S+)/g)].map(match => match[1]).filter(use => !use.startsWith("./") && !/@[0-9a-f]{40}$/.test(use))).toEqual([]);
});

test("the release workflows check the changelog section by content, refuse tags off main, find drafts, and run the changelog script from the workflow's own commit", () => {
  const read = (file: string) => readFileSync(path.join(root, file), "utf8");
  const release = read(".github/workflows/release-claude-code.yml");
  expect(release).not.toContain("-s <(");
  expect(release).toContain("grep -q '[^[:space:]]'");
  expect(release).toContain("fetch-depth: 0");
  expect(release).toContain("git merge-base --is-ancestor HEAD origin/main");
  // Both workflows draft through one action, which finds drafts by listing every release and reads the changelog script beside itself.
  const draft = read(".github/actions/draft-release/action.yml");
  expect(draft).toContain("--paginate");
  expect(draft).toContain("grep -q '[^[:space:]]'");
  expect(draft).not.toContain("releases/tags/");
  // Same install as the CI workflow.
  expect(release).toContain("uses: ./.github/actions/install-claude-code");
  expect(read(".github/workflows/claude-code.yml")).toContain("uses: ./.github/actions/install-claude-code");
  expect(read(".github/actions/install-claude-code/action.yml")).toContain('npm install --global --prefix "$RUNNER_TEMP/claude-code"');
  expect(release).toContain("DISABLE_AUTOUPDATER");
  for (const text of [release, flow]) {
    expect(text).not.toMatch(/-f scripts\/changelog-section\.awk/);
    expect(text).toContain("path: .workflow");
    expect(text).toContain("uses: ./.workflow/.github/actions/draft-release");
    expect(text).toContain(".github/actions/draft-release\n");
  }
});

test("the Claude release drafts the release, adds a plugin-only commit without force, then publishes; npm publishes serialise per package", () => {
  const release = readFileSync(path.join(root, ".github/workflows/release-claude-code.yml"), "utf8");
  const at = (text: string) => { const i = release.indexOf(text); expect(i, text).toBeGreaterThan(0); return i; };
  expect(at("uses: ./.workflow/.github/actions/draft-release")).toBeLessThan(at('git/refs/heads/$BRANCH" -f sha'));
  expect(at('git/refs/heads/$BRANCH" -f sha')).toBeLessThan(at("gh release edit"));
  expect(readFileSync(path.join(root, ".github/actions/draft-release/action.yml"), "utf8")).toContain("--draft");
  expect(release).toContain("gh release edit \"$TAG\" --draft=false");
  expect(release).toContain("-F force=false");
  expect(release).not.toContain("force=true\n");
  // One tree with only plugins/claude-code of the tag, parented on the branch tip.
  expect(release).toContain("git rev-parse HEAD:plugins/claude-code");
  expect(release).toContain('path: "plugins"');
  expect(release).toContain("git/commits");
  expect(release.match(/set -o pipefail/g)).toHaveLength(1);
  expect(release).toContain("has no plugin version");
  expect(release).not.toContain("workflow-scoped");
  expect(release).toContain("actions/setup-node");
  expect(publishJobs.publish).toContain("group: npm-${{ matrix.prefix }}");
  expect(publishJobs.publish).toContain("cancel-in-progress: false");
});

// The rows of the compatibility table of docs/how-to/install.md: host, minimum host, tested host, minimum Kata, tested Kata.
const compatibilityRow = (host: string) => {
  const row = readFileSync(path.join(root, "docs/how-to/install.md"), "utf8").split("\n").find(line => line.startsWith(`| ${host} |`));
  expect(row, host).toBeDefined();
  const [, , minimumHost, testedHost, minimumKata, testedKata] = row!.split("|").map(cell => cell.trim());
  return { minimumHost, testedHost, minimumKata, testedKata };
};

test("the oh-my-pi minimum is the same in the plugin, the attention workflow and the compatibility table", () => {
  const { minimumHost } = compatibilityRow("oh-my-pi");
  expect(readFileSync(path.join(root, "plugins/oh-my-pi/src/kata.ts"), "utf8").match(/^const OMP_MINIMUM = "([^"]+)";$/m)?.[1]).toBe(minimumHost);
  expect(readFileSync(path.join(root, ".github/workflows/omp-attention.yml"), "utf8").match(/^\s+OMP_VERSION: "([^"]+)"$/m)?.[1]).toBe(minimumHost);
});

test("the Hermes release and the tested Kata are the same in the pin, the manifest, the Hermes workflow and the compatibility table", () => {
  const row = compatibilityRow("Hermes Agent");
  expect(HERMES_VERSION).toBe(row.minimumHost);
  expect(HERMES_VERSION).toBe(row.testedHost);
  expect(readFileSync(path.join(root, "plugins/hermes/plugin.yaml"), "utf8").match(/^requires_hermes: ">=([^"]+)"$/m)?.[1]).toBe(row.minimumHost);
  expect(readFileSync(path.join(root, ".github/workflows/hermes.yml"), "utf8").match(/^\s+kata-version: "([^"]+)"$/m)?.[1]).toBe(row.testedKata);
});
