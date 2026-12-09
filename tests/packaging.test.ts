import { expect, test } from "bun:test";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
const root = path.resolve(import.meta.dir, "..");
const json = (name: string) => JSON.parse(readFileSync(path.join(root, name), "utf8"));
// npm's trusted publisher names this one workflow file for every package. Its jobs, by name:
const flow = readFileSync(path.join(root, ".github/workflows/publish-pi.yml"), "utf8");
const publishJobs = Object.fromEntries(flow.split(/^jobs:\n/m)[1].split(/^(?=  [\w-]+:\n)/m).map(job => [job.match(/^  ([\w-]+):/)![1], job]));
const packages: { prefix: string; dir: string }[] = JSON.parse(flow.match(/PACKAGES: '(.+)'/)![1]);

test("host manifests expose only the intended host and declare pi's supplied peers", () => {
  const omp = json("plugins/oh-my-pi/package.json");
  expect(omp.pi).toBeUndefined();
  expect(omp.omp.extensions).toEqual(["./kata.ts"]);
  expect(json("package.json").pi.extensions).toEqual(["./plugins/pi/kata.ts"]);
  const pi = json("plugins/pi/package.json");
  expect(pi.pi.extensions).toEqual(["./kata.ts"]);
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
  expect(manifest.exports["."]).toBe("./kata.ts");
  expect(manifest.exports["./server"]).toBeUndefined();
  expect(Bun.resolveSync(manifest.name, dir)).toBe(path.join(dir, "kata.ts"));
  expect(manifest.publishConfig.access).toBe("public");
  expect(manifest.dependencies).toBeUndefined();
  // Trusted publishing names publish-pi.yml, so every package publishes from a job in that file.
  expect(existsSync(path.join(root, ".github/workflows/publish-opencode.yml"))).toBe(false);
  expect(Object.keys(publishJobs)).toEqual(["verify", "publish"]);
  // The job with publish rights runs pinned actions, and only after the verify job.
  expect(publishJobs.publish).toContain("needs: verify");
  expect([...flow.matchAll(/uses: (\S+)/g)].map(match => match[1]).filter(use => !use.startsWith("./") && !/@[0-9a-f]{40}$/.test(use))).toEqual([]);
  expect(packages).toContainEqual({ prefix: "opencode", dir: "opencode" });
  expect(flow).toContain("id-token: write");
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
  for (const command of commands) expect(command).toBe('sh "$PLUGIN_ROOT/scripts/run.sh" hook');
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

test("omp settings schema and reference match the resolver", async () => {
  const { KEYS, PLUGIN_NAME, REF_GUARD_VALUES } = await import("../plugins/oh-my-pi/settings");
  const manifest = json("plugins/oh-my-pi/package.json");
  expect(PLUGIN_NAME).toBe(manifest.name);
  const settings = manifest.omp.settings;
  const docs = readFileSync(path.join(root, "docs/reference/oh-my-pi.md"), "utf8");
  expect(Object.keys(settings).sort()).toEqual(Object.keys(KEYS).sort());
  for (const [name, key] of Object.entries(KEYS)) {
    expect(settings[name].default).toBe(key.default);
    expect(settings[name].env).toBe(key.env);
    expect(settings[name].type).toBe(settings[name].values ? "enum" : typeof key.default);
    expect(docs).toContain(`| \`${key.env}\` | \`${name}\` | \`${JSON.stringify(key.default)}\` |`);
  }
  expect(settings.refGuard.values).toEqual([...REF_GUARD_VALUES]);
});

test("each plugin's newest changelog release is the version its manifest ships", () => {
  const manifests = { pi: "package.json", "oh-my-pi": "package.json", opencode: "package.json", "claude-code": ".claude-plugin/plugin.json", codex: ".codex-plugin/plugin.json", antigravity: "package.json" };
  for (const [plugin, manifest] of Object.entries(manifests)) {
    // pi's package changelog parser: a "## " heading that starts with a version, else the section is skipped.
    const versions = readFileSync(path.join(root, "plugins", plugin, "CHANGELOG.md"), "utf8").split("\n")
      .filter(line => line.startsWith("## ")).map(line => line.match(/##\s+\[?(\d+\.\d+\.\d+)\]?/)?.[1]).filter(Boolean);
    // Claude Code has no release yet.
    if (versions.length) expect({ plugin, version: versions[0] }).toEqual({ plugin, version: json(`plugins/${plugin}/${manifest}`).version });
  }
  // `pi install git:…` installs the root manifest, so it carries pi's version.
  expect(json("package.json").version).toBe(json("plugins/pi/package.json").version);
});

test("the version `/kata status` reports is the version each plugin's manifest ships", () => {
  const sources = { pi: ["kata.ts", "package.json"], "oh-my-pi": ["kata.ts", "package.json"], opencode: ["kata.ts", "package.json"], "claude-code": ["hooks/settings.ts", ".claude-plugin/plugin.json"], codex: ["version.ts", ".codex-plugin/plugin.json"], antigravity: ["hook.ts", "package.json"] };
  for (const [plugin, [source, manifest]] of Object.entries(sources)) {
    const reported = readFileSync(path.join(root, "plugins", plugin, source), "utf8").match(/^(?:export )?const PLUGIN_VERSION = "([^"]+)";$/m)?.[1];
    expect({ plugin, reported }).toEqual({ plugin, reported: json(`plugins/${plugin}/${manifest}`).version });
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

for (const plugin of ["pi", "oh-my-pi", "opencode"]) {
  test(`the ${plugin} npm tarball carries the license, changelog and every module, and leaves the folder clean`, () => {
    const dir = path.join(root, "plugins", plugin);
    const run = Bun.spawnSync(["npm", "pack", "--dry-run", "--json"], { cwd: dir, stderr: "pipe" });
    expect(run.exitCode).toBe(0);
    const out = run.stdout.toString();
    // npm 11 prints an array of packs, npm 12 an object keyed by package name.
    const packed = JSON.parse(out.slice(out.search(/^[[{]/m)));
    const files = (Array.isArray(packed) ? packed[0] : Object.values<{ files: { path: string }[] }>(packed)[0]).files.map((f: { path: string }) => f.path);
    expect(files).toEqual(expect.arrayContaining(["LICENSE", "CHANGELOG.md", "README.md", "package.json"]));
    // Every module the entry reaches ships: the tarball holds each .ts file the folder has.
    for (const file of readdirSync(dir).filter(name => name.endsWith(".ts"))) expect(files).toContain(file);
    expect(existsSync(path.join(dir, "LICENSE"))).toBe(false);
  });
}

test("each distributable keeps its complete local import graph inside its folder", () => {
  for (const plugin of ["oh-my-pi", "pi", "opencode"]) {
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
    visit(path.join(dir, "kata.ts"));
    expect(visited.has(path.join(dir, "kata-core.ts"))).toBe(true);
  }
});

test("the Claude marketplace lists the plugin folder under the plugin manifest's own name and version", () => {
  const marketplace = json(".claude-plugin/marketplace.json");
  const manifest = json("plugins/claude-code/.claude-plugin/plugin.json");
  const listed = marketplace.plugins.find((plugin: any) => plugin.name === manifest.name);
  expect(listed).toMatchObject({ name: manifest.name, version: manifest.version });
  expect(existsSync(path.join(root, listed.source, ".claude-plugin/plugin.json"))).toBe(true);
});
